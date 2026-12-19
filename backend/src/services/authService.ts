import { randomUUID } from 'node:crypto'
import { prisma, type SafeUser } from '../lib/prisma.js'
import { IP_NOT_ALLOWED_MESSAGE, isBlockedByIpRestriction } from '../lib/ipAllowlist.js'
import {
  verifyPassword,
  hashPassword,
  verifyPasswordConstantWork,
  generateTokenPair,
  verifyRefreshToken,
  getRefreshTokenExpiry,
  hashToken,
} from '../lib/auth.js'
import { ApiError, BadRequestError } from '../middlewares/errorHandler.js'
import { writeAuditLog } from './auditService.js'
import { checkLoginFailureSpike } from './loginFailureWatch.js'
import { ACCOUNT_LOCK_MINUTES, ACCOUNT_LOCKED_MESSAGE, MAX_FAILED_LOGIN_ATTEMPTS, isLocked, registerFailedAttempt, type RequestContext } from './accountLockout.js'
import { consumeMfaCode, MFA_CODE_INVALID_MESSAGE, MFA_CODE_REQUIRED_MESSAGE } from './mfaService.js'
import { generateTemporaryPassword } from './usersService.js'
import { logger } from '../utils/logger.js'
import { Prisma, type UserRole } from '@prisma/client'
import { PASSWORD_HISTORY_GENERATIONS, PASSWORD_MAX_AGE_DAYS } from '@hotel-revenue-system/shared/validation'
import { isPasswordExpired, isReusedPassword, replacePassword } from './passwordHistory.js'

// ======================================
// Types
// ======================================

interface LoginInput {
  email: string
  password: string
  /** 多要素認証の確認コードか回復コード（有効な人だけ） */
  mfaCode?: string
}

interface RegisterInput {
  email: string
  /** 省略すると招待（一時パスワードを発行し、初回ログインで変更させる — #89） */
  password?: string
  name: string
  role?: UserRole
  hotelId?: string
  /** 運営だけが指定できる所属テナント（#81） */
  tenantId?: string
}


interface AuthResult {
  /** trial はトライアルのユーザーだけに付く（画面上部に残り日数を出す）。ログイン以外では付けない */
  user: SafeUser & { trial?: { expiresAt: Date } | null }
  tokens: {
    accessToken: string
    refreshToken: string
  }
}

// ======================================
// Service Functions
// ======================================

/**
 * ログイン失敗時に返す唯一のメッセージ（S-8）。
 * 「メールアドレスが存在しない」「パスワードが違う」「アカウントが無効」を
 * 区別できないようにするため、すべてこの文言・401 で返す。
 */
export const INVALID_CREDENTIALS_MESSAGE = 'メールアドレスまたはパスワードが正しくありません'

export { MAX_FAILED_LOGIN_ATTEMPTS, ACCOUNT_LOCK_MINUTES }

export { isPasswordExpired }

/**
 * セッションを消す操作と回転を直列化するため、User 行を先にロックする。
 * RefreshToken だけを先に掴むと、User を持った回転と互いに待ち合うことがある
 */
async function lockUserForSessionMutation(tx: Prisma.TransactionClient, userId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ isActive: boolean }[]>`
    SELECT "isActive" FROM "User" WHERE "id" = ${userId} FOR UPDATE
  `
  return rows[0]?.isActive ?? false
}

/** 端末ごとのセッション識別子（リフレッシュトークンのDB行だけに置き、JWTには入れない） */
function generateSessionId(): string {
  return randomUUID()
}

type TenantSessionState = {
  isActive: boolean
  trialExpiresAt: Date | null
  ipRestrictionEnabled: boolean
  ipAllowlist: unknown
}

/**
 * RefreshToken を作る処理は Tenant → User の順にする。insert の参照整合性チェックが
 * テナント単位の停止・削除の行ロックを待つだけでは、User を持ったまま Tenant を待って行き詰まることがある
 */
async function lockTenantForSessionMutation(
  tx: Prisma.TransactionClient,
  tenantId: string
): Promise<TenantSessionState | null> {
  const rows = await tx.$queryRaw<TenantSessionState[]>`
    SELECT "isActive", "trialExpiresAt", "ipRestrictionEnabled", "ipAllowlist"
    FROM "Tenant" WHERE "id" = ${tenantId} FOR SHARE
  `
  return rows[0] ?? null
}

/**
 * 期限切れなら変更待ち（mustChangePassword）にする。一度立てたら本人が変えるまで残るので、書き込みは期限が切れた1回だけ。
 * 戻り値は変更待ちかどうか
 */
export async function flagExpiredPassword(user: {
  id: string
  tenantId: string | null
  mustChangePassword: boolean
  passwordChangedAt: Date
}): Promise<boolean> {
  if (user.mustChangePassword) return true
  if (!isPasswordExpired(user.passwordChangedAt)) return false
  // 読んだあとに本人がパスワードを変えていたら、古い期限切れ判定で変更待ちへ戻さない
  const { count } = await prisma.user.updateMany({
    where: { id: user.id, passwordChangedAt: user.passwordChangedAt, mustChangePassword: false },
    data: { mustChangePassword: true },
  })
  if (count !== 1) {
    // 先に確定した現在の状態を使う。本人の変更なら false、同時の期限切れ判定や一時パスワード発行なら true になっている
    const current = await prisma.user.findUnique({
      where: { id: user.id },
      select: { mustChangePassword: true },
    })
    return current?.mustChangePassword ?? false
  }
  await writeAuditLog({
    tenantId: user.tenantId,
    userId: user.id,
    action: 'PASSWORD_EXPIRED',
    entity: 'User',
    entityId: user.id,
    newValue: { passwordChangedAt: user.passwordChangedAt.toISOString(), maxAgeDays: PASSWORD_MAX_AGE_DAYS },
  })
  return true
}

/**
 * ログイン失敗を監査ログに残す（S-6）。
 * ブルートフォース検知のため、失敗理由は監査ログにのみ記録し、
 * 呼び出し元がクライアントへ返すメッセージには含めない。
 */
async function recordLoginFailure(
  detail: { email: string; reason: string; tenantId?: string | null; userId?: string | null },
  ctx?: RequestContext
): Promise<void> {
  await writeAuditLog({
    tenantId: detail.tenantId ?? null,
    userId: detail.userId ?? null,
    action: 'LOGIN_FAILED',
    entity: 'User',
    entityId: detail.userId ?? null,
    newValue: { email: detail.email, reason: detail.reason },
    ipAddress: ctx?.ipAddress,
    userAgent: ctx?.userAgent,
  })
  // 1時間に10件を超えたら運用担当に通知する（クラウドチェック 19-2）。失敗しても投げない
  await checkLoginFailureSpike()
}

/** トライアルの期限切れ（トライアル — 期限を過ぎたテナントは契約停止と同じく使えない） */
export function isTrialExpired(
  tenant: { trialExpiresAt: Date | null } | null | undefined,
  now: Date = new Date()
): boolean {
  return Boolean(tenant?.trialExpiresAt && tenant.trialExpiresAt <= now)
}

export const TRIAL_EXPIRED_MESSAGE =
  'トライアル期間が終了しました。延長をご希望の場合は担当者にお問い合わせください'

function assertTenantCanRefresh(
  tenant: { isActive: boolean; trialExpiresAt: Date | null; ipRestrictionEnabled: boolean; ipAllowlist: unknown } | null,
  clientIp?: string
): void {
  if (tenant && !tenant.isActive) {
    throw new ApiError(401, 'このアカウントは現在利用できません')
  }
  if (isTrialExpired(tenant)) {
    throw new ApiError(401, TRIAL_EXPIRED_MESSAGE)
  }
  if (isBlockedByIpRestriction(tenant, clientIp)) {
    throw new ApiError(403, IP_NOT_ALLOWED_MESSAGE)
  }
}

/**
 * アクセストークンの主体を DB の現在の状態で解決する（#78）。
 *
 * アクセストークンは署名だけで検証できるため、そのままでは無効化・降格・
 * テナントの契約停止が有効期限まで反映されない。authenticate が毎リクエスト
 * これを呼び、ユーザーが無効・存在しない、またはテナントが停止されていれば null を返す。
 * ロール・所属は常にこの戻り値（DB の値）を正とし、トークンの中身は信用しない。
 * 主キー検索＋テナントの結合1回なので、1リクエストあたりのコストは小さい。
 */
export async function resolveAuthSubjectService(
  userId: string,
  clientIp: string | undefined,
  tokenPasswordChangedAt: number,
  tokenSessionVersion: number
): Promise<{
  userId: string
  email: string
  role: UserRole
  tenantId: string | null
  hotelId: string | null
  /** 一時パスワードの変更待ち（#89）。authenticate が使える API を絞る */
  mustChangePassword: boolean
  /** テナントの IP 制限（#12）の許可リスト外からのアクセス。authenticate が 403 にする */
  networkBlocked: boolean
} | null> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      email: true,
      role: true,
      tenantId: true,
      hotelId: true,
      isActive: true,
      mustChangePassword: true,
      passwordChangedAt: true,
      sessionVersion: true,
      tenant: {
        select: { isActive: true, trialExpiresAt: true, ipRestrictionEnabled: true, ipAllowlist: true },
      },
    },
  })
  if (!user || !user.isActive) return null
  // パスワードを変えると、以前のパスワードで発行したアクセストークンはすぐ使えないようにする。
  // 期限切れの検査などで変更時刻を過去へ補正しただけではパスワードそのものが変わらないため、後ろへ進んだときだけ無効にする
  if (tokenPasswordChangedAt < user.passwordChangedAt.getTime()) return null
  // 全端末の失効（全ログアウト・MFAリセット・トークン再利用の検知など）では版を進める。
  // リフレッシュトークンだけを消しても、アクセストークンが最長15分残るため
  if (tokenSessionVersion !== user.sessionVersion) return null
  // テナントに属するユーザーは、テナントが停止されていれば使えない（運営は tenant を持たない）
  if (user.tenant && !user.tenant.isActive) return null
  // トライアルの期限を過ぎたテナントも同じ扱い（利用中でも次のリクエストから 401 になる）
  if (isTrialExpired(user.tenant)) return null

  return {
    userId: user.id,
    email: user.email,
    role: user.role,
    tenantId: user.tenantId,
    hotelId: user.hotelId,
    // ログインしたまま期限を過ぎた人も、次のリクエストから変更を求める
    mustChangePassword: await flagExpiredPassword(user),
    networkBlocked: isBlockedByIpRestriction(user.tenant, clientIp),
  }
}

/**
 * ユーザーログイン
 */
export async function loginService(input: LoginInput, ctx?: RequestContext): Promise<AuthResult> {
  const { email, password } = input

  const user = await prisma.user.findUnique({
    where: { email },
    include: {
      tenant: {
        select: { isActive: true, trialExpiresAt: true, ipRestrictionEnabled: true, ipAllowlist: true },
      },
    },
  })

  // ユーザーが存在しない場合もダミーハッシュと比較して同じ計算量を消費する（S-8）。
  // 分岐より前に必ず 1 回 bcrypt を実行することで、応答時間からアカウントの有無を
  // 推測できないようにする。
  const isValidPassword = await verifyPasswordConstantWork(password, user?.password)

  // 「存在しない」「パスワード不一致」「無効化済み」「テナント停止中」「ロック中」を
  // 同一メッセージ・同一ステータスで返す（S-8 / #78）。
  // アカウント列挙と、有効／無効・ロック状態の判別を防ぐ。失敗理由は監査ログにのみ残す。
  // ロック中は正しいパスワードでも通さない（通すとロックが総当たりの妨げにならない）
  const tenantSuspended = Boolean(user?.tenant && !user.tenant.isActive)
  const locked = Boolean(user && isLocked(user))
  if (!user || locked || !isValidPassword || !user.isActive || tenantSuspended) {
    const reason = !user
      ? 'USER_NOT_FOUND'
      : locked
        ? 'LOCKED'
        : !isValidPassword
          ? 'BAD_PASSWORD'
          : !user.isActive
            ? 'INACTIVE'
            : 'TENANT_SUSPENDED'
    if (user && !locked && !isValidPassword) {
      await registerFailedAttempt(user, ctx)
    }
    await recordLoginFailure(
      { email, reason, tenantId: user?.tenantId ?? null, userId: user?.id ?? null },
      ctx
    )
    throw new ApiError(401, INVALID_CREDENTIALS_MESSAGE)
  }

  // トライアルの期限切れは、パスワードが正しいときだけ理由を伝える（アカウントの有無は漏らさない）
  if (isTrialExpired(user.tenant)) {
    await recordLoginFailure(
      { email, reason: 'TRIAL_EXPIRED', tenantId: user.tenantId, userId: user.id },
      ctx
    )
    throw new ApiError(401, TRIAL_EXPIRED_MESSAGE)
  }

  // IP 制限（#12）: 許可リスト外からは、パスワードが正しくてもログインさせない（理由はパスワードが正しいときだけ伝える）
  if (isBlockedByIpRestriction(user.tenant, ctx?.ipAddress)) {
    await recordLoginFailure(
      { email, reason: 'IP_NOT_ALLOWED', tenantId: user.tenantId, userId: user.id },
      ctx
    )
    throw new ApiError(403, IP_NOT_ALLOWED_MESSAGE)
  }

  // 多要素認証（21-3・23-2）。パスワードが正しいときだけ、コードを求める（コードの誤りはパスワードの誤りと同じく数えてロックする）
  if (user.mfaEnabled) {
    if (!input.mfaCode) {
      throw new ApiError(401, MFA_CODE_REQUIRED_MESSAGE, [{ field: 'mfaCode', message: MFA_CODE_REQUIRED_MESSAGE }])
    }
    const used = await consumeMfaCode(user.id, input.mfaCode)
    if (!used) {
      await registerFailedAttempt(user, ctx)
      await recordLoginFailure({ email, reason: 'BAD_MFA_CODE', tenantId: user.tenantId, userId: user.id }, ctx)
      throw new ApiError(401, MFA_CODE_INVALID_MESSAGE, [{ field: 'mfaCode', message: MFA_CODE_INVALID_MESSAGE }])
    }
    if (used === 'recovery') {
      await writeAuditLog({
        tenantId: user.tenantId,
        userId: user.id,
        action: 'MFA_RECOVERY_CODE_USED',
        entity: 'User',
        entityId: user.id,
        ipAddress: ctx?.ipAddress,
        userAgent: ctx?.userAgent,
      })
    }
  }

  // トークン発行はテナント停止・ユーザー無効化と同じ Tenant → User → RefreshToken の順で直列化する。
  // パスワードを確かめたあとに停止やセッション失効が確定した場合は、ここで読み直して発行しない
  const tokens = await prisma.$transaction(async (tx) => {
    if (user.tenantId) {
      const tenant = await lockTenantForSessionMutation(tx, user.tenantId)
      if (!tenant || !tenant.isActive) throw new ApiError(401, INVALID_CREDENTIALS_MESSAGE)
      if (isTrialExpired(tenant)) throw new ApiError(401, TRIAL_EXPIRED_MESSAGE)
      if (isBlockedByIpRestriction(tenant, ctx?.ipAddress)) throw new ApiError(403, IP_NOT_ALLOWED_MESSAGE)
    }

    const active = await lockUserForSessionMutation(tx, user.id)
    if (!active) throw new ApiError(401, INVALID_CREDENTIALS_MESSAGE)
    const currentUser = await tx.user.findUniqueOrThrow({
      where: { id: user.id },
      select: {
        id: true,
        email: true,
        role: true,
        tenantId: true,
        hotelId: true,
        lockedUntil: true,
        password: true,
        passwordChangedAt: true,
        sessionVersion: true,
      },
    })
    if (isLocked(currentUser)) throw new ApiError(401, INVALID_CREDENTIALS_MESSAGE)
    // パスワード照合から発行までにパスワード変更や全失効が入ると、読む前の版では
    // アクセストークンが即座に無効になる。それでもリフレッシュトークンだけ残ると
    // 変更前のパスワードで入ったことになるため、この世代のログインはやり直させる
    if (currentUser.sessionVersion !== user.sessionVersion || currentUser.password !== user.password) {
      throw new ApiError(401, INVALID_CREDENTIALS_MESSAGE)
    }
    const pair = generateTokenPair(currentUser)

    // 期限切れのリフレッシュトークンを掃除する（S-9）。
    // ログアウトせずにセッションを切ると行が残り続けるため、ログインのたびに
    // 当該ユーザーぶんの失効済みトークンを削除する（@@index([expiresAt]) を使用）。
    await tx.refreshToken.deleteMany({
      where: { userId: user.id, expiresAt: { lt: new Date() } },
    })

    // リフレッシュトークンはハッシュのみ保存する
    await tx.refreshToken.create({
      data: {
        tokenHash: hashToken(pair.refreshToken),
        userId: user.id,
        tenantId: user.tenantId,
        sessionId: generateSessionId(),
        expiresAt: getRefreshTokenExpiry(),
      },
    })

    // 成功したら連続失敗の回数とロックを解除する（#78）
    await tx.user.update({
      where: { id: user.id },
      data: { lastLoginAt: new Date(), failedLoginCount: 0, lockedUntil: null },
    })
    return pair
  })
  // パスワードの期限切れ（22-5）。ログインはさせ、画面でパスワードの変更を求める
  user.mustChangePassword = await flagExpiredPassword(user)

  await writeAuditLog({
    tenantId: user.tenantId,
    userId: user.id,
    action: 'LOGIN',
    entity: 'User',
    entityId: user.id,
    ipAddress: ctx?.ipAddress,
    userAgent: ctx?.userAgent,
  })

  const { password: _, tenant, ...userWithoutPassword } = user

  return {
    user: { ...userWithoutPassword, trial: tenant?.trialExpiresAt ? { expiresAt: tenant.trialExpiresAt } : null },
    tokens,
  }
}

/**
 * ユーザー登録（運営 / ADMIN、および自テナント内の MANAGER — N-3 / #52 / #62）
 *
 * テナント分離のため公開登録は提供しない。作成されるユーザーの tenantId は
 * リクエスト側で任意指定させず、テナント側のロール（ADMIN / MANAGER）が作る場合は
 * **作成者自身のテナント**を使う。hotelId から導出すると、他テナントのホテルIDを
 * 送るだけで他テナントにユーザーを作れてしまうため（#52）。
 * 運営（PLATFORM_ADMIN）は自分のテナントを持たないので、従来どおり hotelId の
 * 所属テナントから導出する。
 *
 * ロール別の制約（権限昇格・テナント越えの防止）:
 * - PLATFORM_ADMIN（運営）: テナント横断可。PLATFORM_ADMIN を作れる唯一のロール
 * - ADMIN（テナント管理者）: 自テナント内のみ。ADMIN / MANAGER / OPERATOR を作れる
 * - MANAGER: 自テナント内のみ。hotelId 必須で、ADMIN / PLATFORM_ADMIN は付与できない
 * - ホテルに所属する利用者（hotelId あり）: 作成先は自ホテルに限る（#79）
 */
export async function registerService(
  input: RegisterInput,
  createdBy: { userId: string; tenantId: string | null; role: UserRole; hotelId?: string | null },
  ctx?: RequestContext
): Promise<{ user: SafeUser; temporaryPassword: string | null }> {
  const { email, password, name, role, hotelId, tenantId: requestedTenantId } = input
  const isPlatformAdmin = createdBy.role === 'PLATFORM_ADMIN'

  // テナントの直接指定は運営だけ（#81）。テナント側のロールは自テナントにしか作れない
  if (requestedTenantId !== undefined && !isPlatformAdmin) {
    throw new ApiError(403, 'テナントを指定してユーザーを作成できるのは運営のみです')
  }
  if (requestedTenantId !== undefined && role === 'PLATFORM_ADMIN') {
    throw new ApiError(400, '運営（PLATFORM_ADMIN）ユーザーはテナントに所属させられません')
  }
  const isTenantManager = createdBy.role === 'MANAGER'

  // 運営ロールを作れるのは運営だけ（テナント側から運営権限が生えないようにする — #62）
  if (role === 'PLATFORM_ADMIN' && !isPlatformAdmin) {
    throw new ApiError(403, '運営（PLATFORM_ADMIN）ロールを付与できるのは運営のみです')
  }
  // 運営はホテルにも属さない（「運営 ⇔ tenantId が null」— R-3-5）
  if (role === 'PLATFORM_ADMIN' && hotelId) {
    throw new ApiError(400, '運営（PLATFORM_ADMIN）ユーザーはホテルに所属させられません')
  }

  // ホテルに所属する利用者は、自ホテルにしかユーザーを作れない（#79）。
  // テナント全体を見るユーザー（hotelId なし）も作れない（自分より広い範囲の権限になるため）
  if (!isPlatformAdmin && createdBy.hotelId && hotelId !== createdBy.hotelId) {
    throw new ApiError(403, '所属ホテル以外にはユーザーを作成できません')
  }

  if (isTenantManager) {
    if (!hotelId) {
      throw new ApiError(400, 'ホテルIDは必須です')
    }
    if (role === 'ADMIN') {
      throw new ApiError(403, 'ADMIN ロールを付与できるのは ADMIN のみです')
    }
  }

  // テナント側のロールは自分のテナントに属していなければユーザーを作れない
  if (!isPlatformAdmin && !createdBy.tenantId) {
    throw new ApiError(403, 'テナントに所属していないため、ユーザーを作成できません')
  }

  const existingUser = await prisma.user.findUnique({
    where: { email },
  })

  // メールアドレスは全テナントで一意なので、他社や運営が使っているアドレスでもここで弾かれる。
  // 「既に登録されています」と書くと、そのアドレスがこのサービスのどこかに居ると分かってしまうため、
  // 運営のテナント作成（provisioningService）と同じ中立の文言にする（R-3-3）。
  // 弾かれたこと自体は伝わる（全テナントで一意である限り避けられない）が、何が理由かは書かない
  if (existingUser) {
    throw new ApiError(409, 'このメールアドレスは登録できません')
  }

  let tenantId: string | null = isPlatformAdmin ? null : createdBy.tenantId

  if (requestedTenantId !== undefined) {
    const tenant = await prisma.tenant.findUnique({ where: { id: requestedTenantId } })
    if (!tenant) {
      throw new ApiError(400, '指定されたテナントが見つかりません')
    }
    tenantId = tenant.id
  }

  if (hotelId) {
    // テナント側のロールでは、自テナントのホテルに限定して検索する。
    // 他テナントのホテルIDを送られても「見つからない」と同じ 400 になり、
    // そのホテルが存在するかどうかは判別できない（#52）
    const hotel = await prisma.hotel.findFirst({
      where: {
        id: hotelId,
        isActive: true,
        ...(!isPlatformAdmin && { tenantId: createdBy.tenantId as string }),
      },
    })

    if (!hotel) {
      throw new ApiError(400, '指定されたホテルが見つかりません')
    }
    if (requestedTenantId !== undefined && hotel.tenantId !== requestedTenantId) {
      throw new ApiError(400, '指定されたホテルは指定されたテナントに属していません')
    }

    tenantId = hotel.tenantId
  }

  // 「運営 ⇔ tenantId が null」（R-3-5）。運営がテナント側のロールを作るときは、
  // tenantId か所属ホテルを指定させ、どのテナントにも属さない ADMIN / MANAGER / OPERATOR を残さない
  if (role !== 'PLATFORM_ADMIN' && !tenantId) {
    throw new ApiError(400, 'テナントのユーザーにはテナントかホテルの指定が必要です')
  }

  // 契約停止中のテナントにはユーザーを増やさない（運営も含む — R-3-7）
  if (tenantId) {
    const tenant = await prisma.tenant.findUnique({ where: { id: tenantId }, select: { isActive: true } })
    if (!tenant?.isActive) {
      throw new ApiError(400, '契約停止中のテナントにはユーザーを作成できません')
    }
  }

  // パスワードを省略したら招待（#89）: 一時パスワードを発行し、初回ログインで変更させる
  const temporaryPassword = password === undefined ? generateTemporaryPassword() : null
  const hashedPassword = await hashPassword(password ?? (temporaryPassword as string))

  let user
  try {
    user = await prisma.$transaction(async (tx) => {
      // 停止・削除と同じ Tenant → User の順でロックし、事前確認のあとに契約状態が変わらないようにする
      if (tenantId) {
        const tenants = await tx.$queryRaw<Array<{ isActive: boolean }>>`
          SELECT "isActive" FROM "Tenant" WHERE "id" = ${tenantId} FOR UPDATE
        `
        if (!tenants[0]?.isActive) {
          throw new ApiError(400, '契約停止中のテナントにはユーザーを作成できません')
        }
      }
      return tx.user.create({
        data: {
          email,
          password: hashedPassword,
          name,
          role,
          hotelId,
          tenantId,
          mustChangePassword: temporaryPassword !== null,
        },
      })
    })
  } catch (error) {
    // 同時登録では事前確認のあとに一意制約へ当たる。エラー処理の汎用文言にせず、事前確認と同じ中立の文言にそろえる
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ApiError(409, 'このメールアドレスは登録できません')
    }
    throw error
  }

  await writeAuditLog({
    tenantId,
    userId: createdBy.userId,
    action: 'CREATE',
    entity: 'User',
    entityId: user.id,
    newValue: {
      email: user.email,
      name: user.name,
      role: user.role,
      hotelId: user.hotelId,
      invited: temporaryPassword !== null,
    },
    ipAddress: ctx?.ipAddress,
    userAgent: ctx?.userAgent,
  })

  const { password: _, ...userWithoutPassword } = user

  return { user: userWithoutPassword, temporaryPassword }
}

/**
 * 回転直後の再提示を「盗用」ではなく「正規利用者の競合」とみなす猶予時間（#49-4）。
 * フロントエンドはリフレッシュを単一化しているため、これを超える再提示は通常発生しない。
 */
const REFRESH_REUSE_GRACE_MS = 10_000

/**
 * トークンをリフレッシュ（ローテーション方式 — #49-4）
 *
 * 回転済みのトークンは行を消さず `revokedAt` を立てて残す。こうすることで
 * 「既に使われたトークンがもう一度提示された」＝盗まれて再生された可能性を検知でき、
 * その場合は当該ユーザーの全リフレッシュトークンを失効させて全端末で再ログインを強制する。
 *
 * 失効と新規発行は1トランザクションで行う。分けて実行すると、削除と作成の間で
 * 落ちた場合にセッションだけが消える（ユーザーが理由なくログアウトされる）。
 */
export async function refreshTokenService(refreshToken: string, clientIp?: string): Promise<AuthResult> {
  // 署名不正・期限切れ・アクセストークンの流用（type クレーム違い）はすべて 401 にする。
  // verifyRefreshToken は素の Error を投げるため、そのままだと errorHandler が 500 にしてしまい、
  // クライアントが「再ログインが必要」を判別できなかった
  try {
    verifyRefreshToken(refreshToken)
  } catch (error) {
    throw new ApiError(401, error instanceof Error ? error.message : '無効なリフレッシュトークンです')
  }

  const storedToken = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashToken(refreshToken) },
    include: {
      user: {
        include: {
          tenant: {
            select: { isActive: true, trialExpiresAt: true, ipRestrictionEnabled: true, ipAllowlist: true },
          },
        },
      },
    },
  })

  if (!storedToken) {
    throw new ApiError(401, '無効なリフレッシュトークンです')
  }

  // 再利用検知: 一度回転させたトークンの再提示。
  //
  // ただし回転直後（猶予時間内）の再提示は、複数タブが同時にリフレッシュした等の
  // 正規利用者側の競合であることがほとんどなので、401 を返すだけに留める。
  // ここで全端末を切ると、タブを2枚開いていただけでログアウトされてしまう。
  // 猶予を過ぎてからの再提示は盗用として扱い、正規利用者ごとセッションを切る
  // （どちらが提示したか区別できない以上、攻撃者だけを切ることはできない）。
  if (storedToken.revokedAt) {
    const revokedAt = storedToken.revokedAt
    if (Date.now() - revokedAt.getTime() <= REFRESH_REUSE_GRACE_MS) {
      throw new ApiError(401, '無効なリフレッシュトークンです')
    }

    await prisma.$transaction(async (tx) => {
      await lockUserForSessionMutation(tx, storedToken.userId)
      // 読み出しからロック取得までにパスワード変更などが全消去と再発行を済ませた場合は、
      // その新しい世代まで消さない。消えていない証拠の行があるときだけ全失効に進む
      const evidence = await tx.refreshToken.findUnique({
        where: { id: storedToken.id },
        select: { revokedAt: true },
      })
      if (!evidence?.revokedAt || evidence.revokedAt.getTime() !== revokedAt.getTime()) {
        throw new ApiError(401, '無効なリフレッシュトークンです')
      }
      await tx.user.update({ where: { id: storedToken.userId }, data: { sessionVersion: { increment: 1 } } })
      await tx.refreshToken.deleteMany({ where: { userId: storedToken.userId } })
    })
    await writeAuditLog({
      tenantId: storedToken.user.tenantId,
      userId: storedToken.userId,
      action: 'TOKEN_REUSE_DETECTED',
      entity: 'RefreshToken',
      entityId: storedToken.id,
      newValue: { revokedAt: storedToken.revokedAt, scope: 'all' },
    })
    logger.warn(
      { userId: storedToken.userId, tokenId: storedToken.id },
      '失効済みリフレッシュトークンが再提示されたため、当該ユーザーの全トークンを失効させました'
    )
    throw new ApiError(401, '無効なリフレッシュトークンです')
  }

  if (storedToken.expiresAt < new Date()) {
    await prisma.refreshToken.delete({
      where: { id: storedToken.id },
    })
    throw new ApiError(401, 'リフレッシュトークンの有効期限が切れています')
  }

  if (!storedToken.user.isActive) {
    throw new ApiError(401, 'このアカウントは無効化されています')
  }

  // テナントの契約停止・期限切れ・IP 制限ではトークンを更新させない（#78, #12）
  assertTenantCanRefresh(storedToken.user.tenant, clientIp)

  const tokens = await prisma.$transaction(async (tx) => {
    // テナント単位の停止・削除は Tenant → User → RefreshToken の順で進む。
    // 回転も最初に Tenant を共有ロックして同じ順にする。insert の参照整合性チェックが
    // 削除済みの Tenant 行ロックを待つだけになり、User を持ったまま Tenant を待って行き詰まることはない
    if (storedToken.user.tenantId) {
      const tenant = await lockTenantForSessionMutation(tx, storedToken.user.tenantId)
      if (!tenant) {
        throw new ApiError(401, 'このアカウントは現在利用できません')
      }
      assertTenantCanRefresh(tenant, clientIp)
    }

    // 無効化・パスワード変更・MFAリセットは User を書き換えてから RefreshToken を消す。
    // ここでも先に User 行をロックして同じ順序にし、削除と回転が重なって新しいトークンだけ残るのを防ぐ
    const active = await lockUserForSessionMutation(tx, storedToken.userId)
    if (!active) {
      throw new ApiError(401, 'このアカウントは無効化されています')
    }

    // revokedAt: null を条件に含めることで、同時に届いた2本目のリフレッシュ要求は
    // count 0 になり、トークンが二重に発行されない（更新は行ロックで直列化される）。
    const revoked = await tx.refreshToken.updateMany({
      where: { id: storedToken.id, revokedAt: null },
      data: { revokedAt: new Date() },
    })
    if (revoked.count === 0) {
      throw new ApiError(401, '無効なリフレッシュトークンです')
    }

    const pair = generateTokenPair(storedToken.user)
    await tx.refreshToken.create({
      data: {
        tokenHash: hashToken(pair.refreshToken),
        userId: storedToken.user.id,
        tenantId: storedToken.user.tenantId,
        sessionId: storedToken.sessionId,
        expiresAt: getRefreshTokenExpiry(),
      },
    })
    return pair
  })

  const { password: _, tenant: _tenant, ...userWithoutPassword } = storedToken.user

  return {
    user: userWithoutPassword,
    tokens,
  }
}

/**
 * ログアウト
 */
export async function logoutService(
  refreshToken: string,
  actor: { userId: string; tenantId: string | null },
  ctx?: RequestContext
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // 回転と同じ User 行ロックで直列化する。先に回転が確定していた場合は、
    // 使用済みになった提示トークンの sessionId をたどり、回転でできた後続の
    // リフレッシュトークンも同じ端末として消す。逆にログアウトが先なら、
    // 待たされていた回転は行が消えているため失敗する
    await lockUserForSessionMutation(tx, actor.userId)
    const stored = await tx.refreshToken.findFirst({
      where: { tokenHash: hashToken(refreshToken), userId: actor.userId },
      select: { sessionId: true },
    })
    if (stored) {
      await tx.refreshToken.deleteMany({
        where: { userId: actor.userId, sessionId: stored.sessionId },
      })
    }
  })

  await writeAuditLog({
    tenantId: actor.tenantId,
    userId: actor.userId,
    action: 'LOGOUT',
    entity: 'User',
    entityId: actor.userId,
    newValue: { scope: 'current' },
    ipAddress: ctx?.ipAddress,
    userAgent: ctx?.userAgent,
  })
}

/**
 * 全デバイスからログアウト
 */
export async function logoutAllService(
  actor: { userId: string; tenantId: string | null },
  ctx?: RequestContext
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockUserForSessionMutation(tx, actor.userId)
    await tx.user.update({ where: { id: actor.userId }, data: { sessionVersion: { increment: 1 } } })
    await tx.refreshToken.deleteMany({ where: { userId: actor.userId } })
  })

  await writeAuditLog({
    tenantId: actor.tenantId,
    userId: actor.userId,
    action: 'LOGOUT',
    entity: 'User',
    entityId: actor.userId,
    newValue: { scope: 'all' },
    ipAddress: ctx?.ipAddress,
    userAgent: ctx?.userAgent,
  })
}

/**
 * 現在のユーザー情報を取得
 */
export async function getMeService(
  userId: string
): Promise<SafeUser & { trial: { expiresAt: Date } | null }> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    include: {
      hotel: true,
      tenant: { select: { trialKind: true, trialExpiresAt: true } },
    },
  })

  if (!user) {
    throw new ApiError(404, 'ユーザーが見つかりません')
  }

  const { password: _, tenant, ...userWithoutPassword } = user

  // トライアルのユーザーには期限を返す（画面上部に残り日数を出す）
  const trial = tenant?.trialKind && tenant.trialExpiresAt ? { expiresAt: tenant.trialExpiresAt } : null
  return { ...userWithoutPassword, trial }
}

/** 期限切れトークンの削除を1クエリに閉じ込める件数。導入後の最初の削除でも長時間実行にしないようにする */
export const REFRESH_TOKEN_PURGE_BATCH_SIZE = 1000

/**
 * 期限切れリフレッシュトークンの一括削除（#49-4）。
 *
 * ログイン時の掃除（S-9）はログインしたユーザーぶんしか消さないため、
 * 退職・長期未ログインのアカウントぶんが残り続ける。日次バッチから全体を掃除する。
 * 失効済み（revokedAt あり）の行も expiresAt を過ぎれば再利用検知の役目を終えるので同時に消す。
 */
export async function purgeExpiredRefreshTokensService(): Promise<{ deleted: number }> {
  const where = { expiresAt: { lt: new Date() } }
  let deleted = 0
  for (;;) {
    const rows = await prisma.refreshToken.findMany({ where, select: { id: true }, take: REFRESH_TOKEN_PURGE_BATCH_SIZE })
    if (rows.length === 0) break
    const result = await prisma.refreshToken.deleteMany({ where: { id: { in: rows.map((row) => row.id) } } })
    deleted += result.count
    if (rows.length < REFRESH_TOKEN_PURGE_BATCH_SIZE) break
  }
  return { deleted }
}

/**
 * 本人によるパスワード変更（#89）。
 *
 * 現在のパスワードを確かめてから変更し、一時パスワードの変更待ちを解除する。
 * 盗まれたセッションを残さないよう本人のリフレッシュトークンをすべて失効させ、
 * この操作をした端末には新しいトークンを発行して返す（ログアウトさせない）。
 */
export async function changePasswordService(
  userId: string,
  input: { currentPassword: string; newPassword: string },
  ctx?: RequestContext
): Promise<AuthResult> {
  const user = await prisma.user.findUnique({ where: { id: userId } })
  if (!user || !user.isActive) throw new ApiError(401, 'このアカウントは現在利用できません')

  // セッションだけを盗んだ人が、ここで現在のパスワードを総当たりして本人を締め出せないようにする。
  // 誤りはログイン・多要素認証の確認と同じ失敗として数え、ロック中は正しいパスワードでも通さない
  if (isLocked(user)) throw new ApiError(429, ACCOUNT_LOCKED_MESSAGE)
  if (!(await verifyPassword(input.currentPassword, user.password))) {
    await registerFailedAttempt(user, ctx)
    throw new BadRequestError('現在のパスワードが正しくありません', [
      { field: 'currentPassword', message: '現在のパスワードが正しくありません' },
    ])
  }

  // 直近の世代（今のパスワードを含む）と同じものは使えない（チェックシート 22-5 の更新を形だけにしない）
  if (await isReusedPassword(user, input.newPassword)) {
    const message = `直近${PASSWORD_HISTORY_GENERATIONS}回分のパスワードは使えません`
    throw new BadRequestError(message, [{ field: 'newPassword', message }])
  }

  const hashed = await hashPassword(input.newPassword)
  const { updated, tokens } = await prisma.$transaction(async (tx) => {
    if (user.tenantId) await lockTenantForSessionMutation(tx, user.tenantId)
    await lockUserForSessionMutation(tx, user.id)
    const currentUser = await tx.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { sessionVersion: true },
    })
    // 現在のパスワードを確かめたあとに別の変更・失効が確定していたら、
    // 失効前のセッションによる変更として通さない
    if (currentUser.sessionVersion !== user.sessionVersion) {
      throw new ApiError(401, 'このアカウントは現在利用できません')
    }
    await replacePassword(tx, user, {
      password: hashed,
      mustChangePassword: false,
      passwordChangedAt: new Date(),
      sessionVersion: { increment: 1 },
    })
    const next = await tx.user.findUniqueOrThrow({ where: { id: user.id } })
    // 新しいアクセストークンには変更後の時刻を入れる。変更前の時刻で発行すると自分の変更で無効になる
    const nextTokens = generateTokenPair(next)
    await tx.refreshToken.deleteMany({ where: { userId: user.id } })
    await tx.refreshToken.create({
      data: {
        tokenHash: hashToken(nextTokens.refreshToken),
        userId: user.id,
        tenantId: user.tenantId,
        sessionId: generateSessionId(),
        expiresAt: getRefreshTokenExpiry(),
      },
    })
    return { updated: next, tokens: nextTokens }
  })

  await writeAuditLog({
    tenantId: user.tenantId,
    userId: user.id,
    action: 'PASSWORD_CHANGED',
    entity: 'User',
    entityId: user.id,
    ipAddress: ctx?.ipAddress,
    userAgent: ctx?.userAgent,
  })

  const { password: _, ...userWithoutPassword } = updated
  return { user: userWithoutPassword, tokens }
}
