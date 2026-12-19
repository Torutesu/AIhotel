import { randomBytes } from 'node:crypto'
import { Prisma, type TrialKind } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { config } from '../lib/config.js'
import { hashPassword } from '../lib/auth.js'
import { DEFAULT_WEEKEND_DAYS, todayJst } from '../lib/date.js'
import { BadRequestError, ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import { generateTemporaryPassword } from './usersService.js'
import { replacePassword } from './passwordHistory.js'
import { lockTenantUsersForSessionRevocation } from './sessionRevocation.js'
import { populateDemoHotelData } from './demoDataService.js'
import { deleteHotelReportCache } from './reportsService.js'
import { logger } from '../utils/logger.js'

// トライアル（デモ）アカウントの管理。運営（PLATFORM_ADMIN）専用 API から呼ぶ。
//
// 販売店・営業先ホテルに渡すため、トライアル1件ごとに専用のテナントとデモホテル（デモデータ入り）を作る。
// テナントが分かれているので、触られても他のトライアルや本番の顧客には影響しない（#62 のテナント分離そのまま）。
// 期限（Tenant.trialExpiresAt）を過ぎるとログイン・API 利用ができなくなる（authService.isTrialExpired）。
// 期限から TRIAL_RETENTION_DAYS 日たったテナントは日次バッチが削除する（延長の依頼に備えてすぐには消さない）。

export const TRIAL_DEFAULT_DAYS = 30
export const TRIAL_MAX_DAYS = 90
export const TRIAL_RETENTION_DAYS = 30

const DAY_MS = 86_400_000

export type TrialStatus = 'ACTIVE' | 'EXPIRED' | 'SUSPENDED'

export interface TrialSummary {
  id: string
  name: string
  kind: TrialKind
  note: string | null
  status: TrialStatus
  expiresAt: string
  /** 残り日数（切り上げ）。期限切れなら 0 */
  daysLeft: number
  /** 期限切れのとき、自動削除される日時 */
  purgeAt: string | null
  loginEmail: string | null
  lastLoginAt: string | null
  createdAt: string
}

type TrialTenantRow = {
  id: string
  name: string
  isActive: boolean
  trialKind: TrialKind | null
  trialExpiresAt: Date | null
  trialNote: string | null
  createdAt: Date
  users: Array<{ email: string; lastLoginAt: Date | null }>
}

export function toTrialSummary(tenant: TrialTenantRow, now: Date = new Date()): TrialSummary {
  const expiresAt = tenant.trialExpiresAt as Date
  const expired = expiresAt <= now
  const status: TrialStatus = !tenant.isActive ? 'SUSPENDED' : expired ? 'EXPIRED' : 'ACTIVE'
  // 最終ログインは、所属ユーザーのうち最も新しいもの
  const lastLoginAt = tenant.users
    .map((u) => u.lastLoginAt)
    .filter((d): d is Date => d != null)
    .sort((a, b) => b.getTime() - a.getTime())[0]
  return {
    id: tenant.id,
    name: tenant.name,
    kind: tenant.trialKind as TrialKind,
    note: tenant.trialNote,
    status,
    expiresAt: expiresAt.toISOString(),
    daysLeft: expired ? 0 : Math.ceil((expiresAt.getTime() - now.getTime()) / DAY_MS),
    purgeAt: expired ? new Date(expiresAt.getTime() + TRIAL_RETENTION_DAYS * DAY_MS).toISOString() : null,
    loginEmail: tenant.users[0]?.email ?? null,
    lastLoginAt: lastLoginAt?.toISOString() ?? null,
    createdAt: tenant.createdAt.toISOString(),
  }
}

const TRIAL_SELECT = {
  id: true,
  name: true,
  isActive: true,
  trialKind: true,
  trialExpiresAt: true,
  trialNote: true,
  createdAt: true,
  // 発行時に作る管理者ユーザーを先頭にする（ログイン ID として表示する）
  users: { select: { email: true, lastLoginAt: true }, orderBy: { createdAt: 'asc' as const } },
}

async function findTrial(id: string) {
  const tenant = await prisma.tenant.findFirst({ where: { id, trialKind: { not: null } }, select: TRIAL_SELECT })
  if (!tenant) throw new NotFoundError('トライアル')
  return tenant
}

type LockedTrialRow = Omit<TrialTenantRow, 'users'>

async function lockTrialRow(tx: Prisma.TransactionClient, id: string): Promise<LockedTrialRow> {
  const rows = await tx.$queryRaw<LockedTrialRow[]>`
    SELECT "id", "name", "isActive", "trialKind", "trialExpiresAt", "trialNote", "createdAt"
    FROM "Tenant"
    WHERE "id" = ${id}
    FOR UPDATE
  `
  const tenant = rows[0]
  if (!tenant || tenant.trialKind == null || tenant.trialExpiresAt == null) throw new NotFoundError('トライアル')
  return tenant
}

async function lockTrial(tx: Prisma.TransactionClient, id: string): Promise<TrialTenantRow> {
  const tenant = await lockTrialRow(tx, id)
  const users = await tx.user.findMany({
    where: { tenantId: id },
    select: { email: true, lastLoginAt: true },
    orderBy: { createdAt: 'asc' },
  })
  return { ...tenant, users }
}

/** トライアルの一覧（期限の近い順） */
export async function listTrialsService(now: Date = new Date()): Promise<TrialSummary[]> {
  const tenants = await prisma.tenant.findMany({
    where: { trialKind: { not: null } },
    select: TRIAL_SELECT,
    orderBy: { trialExpiresAt: 'asc' },
  })
  return tenants.map((t) => toTrialSummary(t, now))
}

export interface CreateTrialInput {
  name: string
  kind: TrialKind
  days?: number
  note?: string | null
  /** 省略すると trial-xxxxxx@TRIAL_LOGIN_DOMAIN を自動で作る */
  loginEmail?: string
}

/**
 * トライアルの発行。専用のテナント・デモホテル・管理者ユーザー（ログイン用）を作り、デモデータを入れる。
 * パスワードはこの戻り値で1回だけ返す（DB にはハッシュしか残らない）
 */
export async function createTrialService(
  input: CreateTrialInput,
  now: Date = new Date()
): Promise<{ trial: TrialSummary; password: string }> {
  const days = input.days ?? TRIAL_DEFAULT_DAYS
  const suffix = randomBytes(4).toString('hex')
  const code = `trial-${suffix}`
  const loginEmail = input.loginEmail ?? `trial-${suffix}@${config.TRIAL_LOGIN_DOMAIN}`

  if (await prisma.user.findUnique({ where: { email: loginEmail } })) {
    throw new ConflictError('このログイン ID は既に使われています')
  }

  const password = generateTemporaryPassword()
  const passwordHash = await hashPassword(password)

  const { tenantId, hotelId } = await prisma.$transaction(async (tx) => {
    const tenant = await tx.tenant.create({
      data: {
        code,
        name: input.name,
        trialKind: input.kind,
        trialExpiresAt: new Date(now.getTime() + days * DAY_MS),
        trialNote: input.note ?? null,
      },
    })
    const hotel = await tx.hotel.create({
      data: {
        tenantId: tenant.id,
        name: 'デモホテル東京',
        address: '東京都千代田区丸の内1-1-1',
        totalRooms: 200,
        weekendDays: [...DEFAULT_WEEKEND_DAYS],
        hotelType: 'FULL_SERVICE',
        prefectureCode: '13',
        municipalityCode: '131016',
        marketArea: '丸の内',
        saleOpenDaysBefore: 330,
      },
    })
    await tx.user.create({
      data: {
        email: loginEmail,
        password: passwordHash,
        name: input.name,
        role: 'ADMIN',
        tenantId: tenant.id,
        hotelId: hotel.id,
      },
    })
    return { tenantId: tenant.id, hotelId: hotel.id }
  }).catch((error: unknown) => {
    // 同じログイン ID の同時作成では、事前確認のあとにユーザー作成で一意制約へ当たる。
    // テナント・ホテルはトランザクションで巻き戻るので、汎用の500ではなく事前確認と同じ409にそろえる
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      const target = error.meta?.target
      const fields = Array.isArray(target) ? target.join(',') : String(target ?? '')
      if (fields.includes('email')) throw new ConflictError('このログイン ID は既に使われています')
    }
    throw error
  })

  // デモデータは件数が多いのでトランザクションの外で入れる。失敗したらテナントごと消して、やり直せるようにする
  try {
    await populateDemoHotelData(prisma, { tenantId, hotelId, today: todayJst(now) })
  } catch (error) {
    logger.error({ tenantId, err: error }, 'トライアルのデモデータの作成に失敗したため、発行を取り消します')
    await deleteTenantCompletely(tenantId)
    throw error
  }

  return { trial: toTrialSummary(await findTrial(tenantId), now), password }
}

export interface UpdateTrialInput {
  name?: string
  note?: string | null
  /** false で停止（期限内でも使えなくする）、true で再開 */
  isActive?: boolean
  /** 期限を延ばす日数。期限切れなら今日から数える */
  extendDays?: number
}

export async function updateTrialService(
  id: string,
  input: UpdateTrialInput,
  now: Date = new Date()
): Promise<{ before: TrialSummary; after: TrialSummary }> {
  return prisma.$transaction(async (tx) => {
    // 延長日数の起点と監査ログへ渡す更新前は、ほかの更新・削除を待ったあとの値にする。
    // テナント停止・削除と同じく Tenant → User → RefreshToken の順で進む
    const current = await lockTrial(tx, id)
    const before = toTrialSummary(current, now)

    let trialExpiresAt: Date | undefined
    if (input.extendDays !== undefined) {
      const base = Math.max(now.getTime(), (current.trialExpiresAt as Date).getTime())
      trialExpiresAt = new Date(base + input.extendDays * DAY_MS)
      if (trialExpiresAt.getTime() - now.getTime() > TRIAL_MAX_DAYS * DAY_MS) {
        throw new BadRequestError(`期限は今日から${TRIAL_MAX_DAYS}日以内にしてください`)
      }
    }

    await tx.tenant.update({
      where: { id },
      data: {
        ...(input.name !== undefined && { name: input.name }),
        ...(input.note !== undefined && { trialNote: input.note }),
        ...(input.isActive !== undefined && { isActive: input.isActive }),
        ...(trialExpiresAt && { trialExpiresAt }),
      },
    })
    // 停止したら、ログイン中の端末もすぐに切る。回転と同じく User → RefreshToken の順で直列化し、
    // 再開しても失効前のアクセストークンが復活しないよう版を進める
    if (input.isActive === false) {
      await lockTenantUsersForSessionRevocation(tx, id)
      await tx.user.updateMany({ where: { tenantId: id }, data: { sessionVersion: { increment: 1 } } })
      await tx.refreshToken.deleteMany({ where: { tenantId: id } })
    }

    const after = toTrialSummary(
      {
        ...current,
        name: input.name !== undefined ? input.name : current.name,
        trialNote: input.note !== undefined ? input.note : current.trialNote,
        isActive: input.isActive !== undefined ? input.isActive : current.isActive,
        trialExpiresAt: trialExpiresAt ?? current.trialExpiresAt,
      },
      now
    )
    return { before, after }
  })
}

/** ログイン用パスワードの再発行。新しいパスワードはこの戻り値で1回だけ返す */
export async function resetTrialPasswordService(id: string): Promise<{ trial: TrialSummary; password: string }> {
  const password = generateTemporaryPassword()
  const passwordHash = await hashPassword(password)
  const trial = await prisma.$transaction(async (tx) => {
    // 削除・停止と同じ鍵を取ってから、再発行対象のユーザーを確認する
    const lockedTrial = await lockTrial(tx, id)
    const user = await tx.user.findFirst({ where: { tenantId: id }, orderBy: { createdAt: 'asc' } })
    if (!user) throw new NotFoundError('トライアルのログインユーザー')
    // 再発行前の本人のパスワードは履歴に残す。一時パスワードへ置き換えても、
    // 変更画面で元のパスワードへすぐ戻せないようにする
    await replacePassword(tx, user, {
      // 再発行した日を 90 日の期限の起点にする（作成日のままだと、渡した直後に期限切れになることがある）
      password: passwordHash,
      passwordChangedAt: new Date(),
      failedLoginCount: 0,
      lockedUntil: null,
      isActive: true,
      sessionVersion: { increment: 1 },
    })
    await tx.refreshToken.deleteMany({ where: { userId: user.id } })
    return toTrialSummary(lockedTrial)
  })
  return { trial, password }
}

/**
 * テナントとその中身をすべて消す。ユーザー・監査ログはテナントの削除に連動しないため先に消し、
 * 残り（ホテル・実績・予測など）はテナントの削除に連動して消える（onDelete: Cascade）。
 * リフレッシュトークンはユーザーの削除に連動する。先にユーザーを消し、回転と同じ User → RefreshToken の
 * ロック順にしておかないと、トークンを持った削除がユーザーを待ち、ユーザーを持った回転がトークンを待って行き詰まる
 */
async function deleteLockedTenantCompletely(tx: Prisma.TransactionClient, tenantId: string): Promise<string[]> {
  // 生成済みレポートのキャッシュは DB の cascade では消えない。失敗したときはテナント削除ごと
  // ロールバックして再実行できるよう、DB の行を消す前に消す（キャッシュなら必要時に作り直せる）
  const hotels = await tx.hotel.findMany({ where: { tenantId }, select: { id: true } })
  for (const hotel of hotels) await deleteHotelReportCache(hotel.id)

  await tx.user.deleteMany({ where: { tenantId } })
  // ユーザーの削除で消えるのが正筋だが、tenantId だけが残る不整合データがあっても確実に消す
  await tx.refreshToken.deleteMany({ where: { tenantId } })
  await tx.auditLog.deleteMany({ where: { tenantId } })
  await tx.tenant.delete({ where: { id: tenantId } })
  return hotels.map((h) => h.id)
}

async function deleteReportCachesAfterTenantDelete(hotelIds: string[]): Promise<void> {
  for (const hotelId of hotelIds) {
    try {
      // 削除と並行して生成中だったレポートは、こちらの一覧を撮ったあとに書き終わることがある。
      // テナント削除の確定後にもう一度見て、その書き込みも残さない
      await deleteHotelReportCache(hotelId)
    } catch (error) {
      logger.warn({ err: error, hotelId }, 'テナント削除後のレポートキャッシュ掃除に失敗しました')
    }
  }
}

async function deleteTenantCompletely(tenantId: string, options: { onlyIfExpiredBefore?: Date } = {}): Promise<boolean> {
  let reportHotelIds: string[] = []
  const deleted = await prisma.$transaction(async (tx) => {
    // 停止処理は Tenant → User の順でロックする。削除も最初に Tenant を押さえ、互いに待ち合わないようにする
    const rows = await tx.$queryRaw<Array<{ trialKind: TrialKind | null; trialExpiresAt: Date | null }>>`
      SELECT "trialKind", "trialExpiresAt" FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE
    `
    const tenant = rows[0]
    if (!tenant) {
      if (options.onlyIfExpiredBefore) return false
      throw new NotFoundError('テナント')
    }
    // 自動掃除では、候補を読んでから行を取れるまでに延長されていることがある。
    // 延長と行ロックで直列化し、取れた時点の期限がまだ掃除対象のときだけ消す
    if (
      options.onlyIfExpiredBefore &&
      (!tenant.trialKind || !tenant.trialExpiresAt || tenant.trialExpiresAt >= options.onlyIfExpiredBefore)
    ) {
      return false
    }
    reportHotelIds = await deleteLockedTenantCompletely(tx, tenantId)
    return true
  })
  if (deleted) await deleteReportCachesAfterTenantDelete(reportHotelIds)
  return deleted
}

export async function deleteTrialService(id: string): Promise<TrialSummary> {
  let reportHotelIds: string[] = []
  const before = await prisma.$transaction(async (tx) => {
    // 更新・再発行・日次の掃除と同じ鍵を取ってから、監査ログへ返す削除前の値を読む
    const lockedTrial = await lockTrial(tx, id)
    const summary = toTrialSummary(lockedTrial)
    reportHotelIds = await deleteLockedTenantCompletely(tx, id)
    return summary
  })
  await deleteReportCachesAfterTenantDelete(reportHotelIds)
  return before
}

/** 期限から TRIAL_RETENTION_DAYS 日たったトライアルを削除する（日次バッチ） */
export async function purgeExpiredTrialsService(now: Date = new Date()): Promise<{ deleted: number }> {
  const threshold = new Date(now.getTime() - TRIAL_RETENTION_DAYS * DAY_MS)
  const stale = await prisma.tenant.findMany({
    where: { trialKind: { not: null }, trialExpiresAt: { lt: threshold } },
    select: { id: true },
  })
  let deleted = 0
  const failures: Array<{ id: string; error: unknown }> = []
  for (const { id } of stale) {
    try {
      if (await deleteTenantCompletely(id, { onlyIfExpiredBefore: threshold })) deleted += 1
    } catch (error) {
      // 1件の不整合で後続のトライアルが永久に残らないように最後まで進め、
      // 失敗があったことは日次バッチへエラーとして返す
      failures.push({ id, error })
      logger.error({ tenantId: id, err: error }, '期限切れトライアルの削除に失敗しました')
    }
  }
  if (failures.length > 0) throw new Error(`期限切れトライアルの削除に${failures.length}件失敗しました`)
  return { deleted }
}
