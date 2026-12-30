import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { todayJst } from '../lib/date.js'
import { BadRequestError, NotFoundError } from '../middlewares/errorHandler.js'
import type {
  ImportOtaPromotionsInput,
  OtaAccountInput,
  OtaPromotionInput,
  OtaPromotionsQuery,
} from '../lib/validators.js'
import { IMPORT_TX_TIMEOUT_MS, loadImportHotel, RowErrors, toDate } from './imports/importKit.js'

// OTA 販促（2026-10 PDF c分析06 — OTA販促状況）。
// 各 OTA の実績管理画面の販促（キャンペーン・クーポン）を、取得 PC が取り込む（POST /integrations/imports/ota-promotions）。
// 取り込み前や取得していない OTA の販促は、画面から登録もできる（Campaign の externalCode が null のもの）。
// OTA のアカウント（OtaAccount）は施設ID・パスワードの期限・最後の取得の結果を持つ。パスワードそのものは取得 PC だけが持つ。

const DAY_MS = 86_400_000
const iso = (d: Date) => d.toISOString().slice(0, 10)
const isoOrNull = (d: Date | null) => (d ? iso(d) : null)

export type Participation = 'JOINED' | 'DECLINED' | 'UNDECIDED'
export type LastYearParticipation = 'JOINED' | 'DECLINED' | 'NONE'

/** 前年の同じ販促を探す幅（実施の初めが 300〜430 日前） */
const LAST_YEAR_MIN_DAYS = 300
const LAST_YEAR_MAX_DAYS = 430

/** 販促名から年（2025・2026年 など）と空白を除いたもの。毎年同じ名前で出る販促を前年と結ぶのに使う */
export function promotionSeriesKey(channel: string, name: string): string {
  const base = name
    .normalize('NFKC')
    .replace(/(19|20)\d{2}\s*年?(度)?/g, '')
    .replace(/\s+/g, '')
    .toLowerCase()
  return `${channel.normalize('NFKC').trim().toLowerCase()}|${base}`
}

interface PromotionLike {
  id: string
  channel: string
  name: string
  startDate: Date
  participation: string
  lastYearParticipation: string | null
}

/**
 * 前年の参加。OTA の画面から取り込んだ値があればそれを使い、なければ前年（実施の初めが 300〜430 日前）の
 * 同じ名前の販促の参加状況から出す。見つからなければ「なし」
 */
export function lastYearOf(
  promotion: PromotionLike,
  all: PromotionLike[]
): { value: LastYearParticipation; source: 'imported' | 'matched' | 'none' } {
  if (promotion.lastYearParticipation === 'JOINED' || promotion.lastYearParticipation === 'DECLINED' || promotion.lastYearParticipation === 'NONE') {
    return { value: promotion.lastYearParticipation, source: 'imported' }
  }
  const key = promotionSeriesKey(promotion.channel, promotion.name)
  const candidates = all.filter((p) => {
    if (p.id === promotion.id) return false
    const days = (promotion.startDate.getTime() - p.startDate.getTime()) / DAY_MS
    return days >= LAST_YEAR_MIN_DAYS && days <= LAST_YEAR_MAX_DAYS && promotionSeriesKey(p.channel, p.name) === key
  })
  if (candidates.length === 0) return { value: 'NONE', source: 'none' }
  // 複数あれば参加したものを優先（同じ年に2回出た販促のどちらかに参加していれば「参加」）
  const joined = candidates.some((p) => p.participation === 'JOINED')
  return { value: joined ? 'JOINED' : 'DECLINED', source: 'matched' }
}

const PROMOTION_SELECT = {
  id: true,
  tenantId: true,
  hotelId: true,
  name: true,
  channel: true,
  description: true,
  deadline: true,
  startDate: true,
  endDate: true,
  stayStartDate: true,
  stayEndDate: true,
  participation: true,
  lastYearParticipation: true,
  actualRooms: true,
  sales: true,
  redeemed: true,
  cost: true,
  externalCode: true,
  fetchedAt: true,
} as const

type PromotionRow = {
  id: string
  tenantId: string
  hotelId: string
  name: string
  channel: string
  description: string | null
  deadline: Date | null
  startDate: Date
  endDate: Date
  stayStartDate: Date | null
  stayEndDate: Date | null
  participation: string
  lastYearParticipation: string | null
  actualRooms: number | null
  sales: number | null
  redeemed: number | null
  cost: number | null
  externalCode: string | null
  fetchedAt: Date | null
}

function toView(p: PromotionRow, all: PromotionLike[] = []) {
  const lastYear = lastYearOf(p, all)
  return {
    id: p.id,
    tenantId: p.tenantId,
    hotelId: p.hotelId,
    name: p.name,
    channel: p.channel,
    description: p.description,
    deadline: isoOrNull(p.deadline),
    startDate: iso(p.startDate),
    endDate: iso(p.endDate),
    stayStartDate: isoOrNull(p.stayStartDate),
    stayEndDate: isoOrNull(p.stayEndDate),
    participation: p.participation as Participation,
    lastYearParticipation: lastYear.value,
    lastYearSource: lastYear.source,
    soldRooms: p.actualRooms,
    sales: p.sales,
    redeemed: p.redeemed,
    cost: p.cost,
    // OTA から取り込んだもの（OTA が正。画面では直さない）
    fromOta: p.externalCode != null,
    fetchedAt: p.fetchedAt?.toISOString() ?? null,
  }
}

/** 一覧。既定は実施期間が今日の1年前以降に終わる販促。処理期限（期限なしは実施の初め）の新しい順 */
export async function listOtaPromotionsService(q: OtaPromotionsQuery) {
  const from = q.from ? toDate(q.from) : new Date(todayJst().getTime() - 365 * DAY_MS)
  // 前年の販促と結ぶため、表示より前の分も読む
  const rows = await prisma.campaign.findMany({
    where: { hotelId: q.hotelId, isActive: true, endDate: { gte: new Date(from.getTime() - LAST_YEAR_MAX_DAYS * DAY_MS) } },
    orderBy: [{ startDate: 'desc' }, { createdAt: 'asc' }],
    select: PROMOTION_SELECT,
  })
  return rows
    .filter((r) => r.endDate >= from)
    .map((r) => toView(r, rows))
    .sort((a, b) => (b.deadline ?? b.startDate).localeCompare(a.deadline ?? a.startDate))
}

function promotionData(input: Omit<OtaPromotionInput, 'hotelId'>) {
  return {
    name: input.name,
    channel: input.channel,
    description: input.description ?? null,
    deadline: input.deadline ? toDate(input.deadline) : null,
    startDate: toDate(input.startDate),
    endDate: toDate(input.endDate),
    stayStartDate: input.stayStartDate ? toDate(input.stayStartDate) : null,
    stayEndDate: input.stayEndDate ? toDate(input.stayEndDate) : null,
    participation: input.participation ?? 'UNDECIDED',
    lastYearParticipation: input.lastYearParticipation ?? null,
    actualRooms: input.soldRooms ?? null,
    sales: input.sales ?? null,
    redeemed: input.redeemed ?? null,
    cost: input.cost ?? null,
  }
}

async function hotelTenant(hotelId: string) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true }, select: { tenantId: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  return hotel.tenantId
}

export async function createOtaPromotionService(input: OtaPromotionInput) {
  const tenantId = await hotelTenant(input.hotelId)
  const created = await prisma.campaign.create({
    data: { tenantId, hotelId: input.hotelId, source: 'manual', ...promotionData(input) },
    select: PROMOTION_SELECT,
  })
  return toView(created)
}

async function lockOtaPromotionWrites(tx: Prisma.TransactionClient, hotelId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ota-promotion-write'), hashtext(${hotelId}))`
}

async function findOwnPromotion(tx: Prisma.TransactionClient, id: string, hotelId: string) {
  const found = await tx.campaign.findFirst({ where: { id, hotelId, isActive: true }, select: PROMOTION_SELECT })
  if (!found) throw new NotFoundError('販促')
  if (found.externalCode != null) {
    throw new BadRequestError('OTA から取り込んだ販促は、OTA の管理画面で直してください（次の取り込みで上書きされます）')
  }
  return found
}

export async function updateOtaPromotionService(id: string, input: OtaPromotionInput) {
  return prisma.$transaction(async (tx) => {
    // 画面の更新・削除を直列化し、監査ログの更新前がロック取得後の値になるようにする
    await lockOtaPromotionWrites(tx, input.hotelId)
    const before = await findOwnPromotion(tx, id, input.hotelId)
    const updated = await tx.campaign.updateMany({
      where: { id, hotelId: input.hotelId, isActive: true, externalCode: null },
      data: promotionData(input),
    })
    if (updated.count === 0) throw new NotFoundError('販促')
    const after = await tx.campaign.findUnique({ where: { id }, select: PROMOTION_SELECT })
    if (!after) throw new NotFoundError('販促')
    return { before: toView(before), after: toView(after) }
  })
}

export async function deleteOtaPromotionService(id: string, hotelId: string) {
  return prisma.$transaction(async (tx) => {
    await lockOtaPromotionWrites(tx, hotelId)
    const before = await findOwnPromotion(tx, id, hotelId)
    const deleted = await tx.campaign.deleteMany({ where: { id, hotelId, isActive: true, externalCode: null } })
    if (deleted.count === 0) throw new NotFoundError('販促')
    return toView(before)
  })
}

// ---- OTA のアカウント（取得元） ----

const ACCOUNT_SELECT = {
  id: true,
  tenantId: true,
  hotelId: true,
  channel: true,
  facilityId: true,
  passwordExpiresOn: true,
  lastStatus: true,
  lastMessage: true,
  lastFetchedAt: true,
  refreshRequestedAt: true,
  sortOrder: true,
} as const

type AccountRow = {
  id: string
  tenantId: string
  hotelId: string
  channel: string
  facilityId: string | null
  passwordExpiresOn: Date | null
  lastStatus: string | null
  lastMessage: string | null
  lastFetchedAt: Date | null
  refreshRequestedAt: Date | null
  sortOrder: number
}

/** パスワードの期限までの日数（JST の今日から。期限の日は 0） */
export function passwordDaysLeft(expiresOn: Date | null, today: Date): number | null {
  if (!expiresOn) return null
  return Math.round((expiresOn.getTime() - today.getTime()) / DAY_MS)
}

function accountView(a: AccountRow, today: Date) {
  return {
    id: a.id,
    tenantId: a.tenantId,
    hotelId: a.hotelId,
    channel: a.channel,
    facilityId: a.facilityId,
    passwordExpiresOn: isoOrNull(a.passwordExpiresOn),
    passwordDaysLeft: passwordDaysLeft(a.passwordExpiresOn, today),
    status: (a.lastStatus as 'OK' | 'FAILED' | null) ?? null,
    message: a.lastMessage,
    lastFetchedAt: a.lastFetchedAt?.toISOString() ?? null,
    refreshRequestedAt: a.refreshRequestedAt?.toISOString() ?? null,
    sortOrder: a.sortOrder,
  }
}

export async function listOtaAccountsService(hotelId: string) {
  const rows = await prisma.otaAccount.findMany({
    where: { hotelId },
    orderBy: [{ sortOrder: 'asc' }, { channel: 'asc' }],
    select: ACCOUNT_SELECT,
  })
  const today = todayJst()
  return rows.map((r) => accountView(r, today))
}

async function lockOtaAccountWrite(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ota-account-write'), hashtext(${hotelId}))`
}

/** チャネルごとに1件。同じチャネルがあれば施設ID・パスワードの期限・並び順を更新する */
export async function upsertOtaAccountService(input: OtaAccountInput) {
  const tenantId = await hotelTenant(input.hotelId)
  const data = {
    facilityId: input.facilityId ?? null,
    passwordExpiresOn: input.passwordExpiresOn ? toDate(input.passwordExpiresOn) : null,
    ...(input.sortOrder != null ? { sortOrder: input.sortOrder } : {}),
  }
  return prisma.$transaction(async (tx) => {
    // 画面からの保存と取得 PC の結果書き込みを同じ鍵で直列化し、登録/更新の応答と監査ログを実際の書き込みに合わせる
    await lockOtaAccountWrite(tx, input.hotelId)
    const before = await tx.otaAccount.findUnique({
      where: { hotelId_channel: { hotelId: input.hotelId, channel: input.channel } },
      select: ACCOUNT_SELECT,
    })
    const after = await tx.otaAccount.upsert({
      where: { hotelId_channel: { hotelId: input.hotelId, channel: input.channel } },
      update: data,
      create: { tenantId, hotelId: input.hotelId, channel: input.channel, ...data },
      select: ACCOUNT_SELECT,
    })
    const today = todayJst()
    return { created: before == null, before: before ? accountView(before, today) : null, after: accountView(after, today) }
  })
}

export async function deleteOtaAccountService(id: string, hotelId: string) {
  return prisma.$transaction(async (tx) => {
    await lockOtaAccountWrite(tx, hotelId)
    const before = await tx.otaAccount.findFirst({ where: { id, hotelId }, select: ACCOUNT_SELECT })
    if (!before) throw new NotFoundError('OTA アカウント')
    await tx.otaAccount.delete({ where: { id } })
    return accountView(before, todayJst())
  })
}

/** 画面の「更新」ボタン。取得 PC が次に GET /integrations/status を見たときに、その OTA を取り直す */
export async function requestOtaRefreshService(id: string, hotelId: string) {
  return prisma.$transaction(async (tx) => {
    await lockOtaAccountWrite(tx, hotelId)
    const found = await tx.otaAccount.findFirst({ where: { id, hotelId }, select: ACCOUNT_SELECT })
    if (!found) throw new NotFoundError('OTA アカウント')
    if (found.refreshRequestedAt) return accountView(found, todayJst())
    const after = await tx.otaAccount.update({ where: { id }, data: { refreshRequestedAt: new Date() }, select: ACCOUNT_SELECT })
    return accountView(after, todayJst())
  })
}

/** 取得 PC に渡す、取り直しを頼まれている OTA */
export async function pendingOtaRefreshChannels(hotelId: string): Promise<string[]> {
  const rows = await prisma.otaAccount.findMany({
    where: { hotelId, refreshRequestedAt: { not: null } },
    orderBy: { refreshRequestedAt: 'asc' },
    select: { channel: true },
  })
  return rows.map((r) => r.channel)
}

type OtaPromotionDb = Prisma.TransactionClient | typeof prisma

async function lockOtaPromotionImport(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ota-promotion-import'), hashtext(${hotelId}))`
}

/**
 * 取得 PC からの取り込み。販促はチャネル＋販促番号で更新・追加する（送らなかった販促は消さない —
 * 終わった販促は OTA の画面から消えるが、一覧には実績として残す）。
 * accounts は OTA ごとの取得の結果。最後の取得・失敗の理由・パスワードの期限を残し、取り直しの依頼を消す
 */
export async function importOtaPromotionsService(input: ImportOtaPromotionsInput) {
  // 取り込み要求を受けた時点を先に押さえる。ホテルや既存販促を読んでいる間に押された「更新」は、
  // このデータには反映されていないので消さない
  const now = new Date()
  const hotel = await loadImportHotel(input.hotelId)
  const errors = new RowErrors()
  input.rows.forEach((row, index) =>
    errors.duplicate(index, 'externalCode', `${row.channel}|${row.externalCode}`, `${row.channel} の販促番号 ${row.externalCode}`)
  )
  const accounts = input.accounts ?? []
  const seen = new Set<string>()
  accounts.forEach((a) => {
    if (seen.has(a.channel)) throw new BadRequestError(`OTA ${a.channel} の取得結果が重複しています`)
    seen.add(a.channel)
  })
  if (accounts.length) {
    const ok = new Set(accounts.filter(a => a.status === 'OK').map(a => a.channel))
    if (input.rows.some(r => !ok.has(r.channel))) throw new BadRequestError('取得成功の記録と販促のチャネルが一致しません')
  }
  errors.throwIfAny()

  const loadSummary = async (db: OtaPromotionDb) => {
    const registered = await db.otaAccount.findMany({
      where: { hotelId: hotel.id, tenantId: hotel.tenantId, channel: { in: accounts.map(a => a.channel) } },
      select: { channel: true, facilityId: true },
    })
    for (const a of accounts) {
      const saved = registered.find(r => r.channel === a.channel)
      if (saved?.facilityId && a.facilityId !== undefined && saved.facilityId !== a.facilityId)
        throw new BadRequestError('登録済みのOTA施設と一致しません。施設設定を確認してください')
    }
    const existing = await db.campaign.findMany({
      where: { hotelId: hotel.id, externalCode: { not: null } },
      select: { channel: true, externalCode: true },
    })
    const known = new Set(existing.map((e) => `${e.channel}|${e.externalCode}`))
    return {
      tenantId: hotel.tenantId,
      dryRun: input.dryRun ?? false,
      total: input.rows.length,
      created: input.rows.filter((r) => !known.has(`${r.channel}|${r.externalCode}`)).length,
      updated: input.rows.filter((r) => known.has(`${r.channel}|${r.externalCode}`)).length,
      accounts: accounts.length,
      failedChannels: accounts.filter((a) => a.status === 'FAILED').map((a) => a.channel),
    }
  }
  if (input.dryRun) return loadSummary(prisma)

  return prisma.$transaction(
    async (tx) => {
      // 同じホテルの販促取り込みを直列化する。直列化しないと、既存確認のあとに別の取り込みが入り、
      // 実際には更新なのに作成と返すことがある
      await lockOtaPromotionImport(tx, hotel.id)
      // 画面からのアカウント保存と同じ鍵も取り、施設IDやパスワード期限の書き込みが入れ違いにならないようにする
      await lockOtaAccountWrite(tx, hotel.id)
      // 件数の確認もロックの内側でやり直す
      const summary = await loadSummary(tx)
      for (const row of input.rows) {
        const { externalCode, ...fields } = row
        const data = { ...promotionData(fields), source: 'ota', fetchedAt: now, isActive: true }
        await tx.campaign.upsert({
          where: { hotelId_channel_externalCode: { hotelId: hotel.id, channel: row.channel, externalCode } },
          // 未送信は維持。明示的なnullと数値の0はそのまま反映する。
          update: {
            ...data,
            description: fields.description,
            deadline: fields.deadline === undefined ? undefined : data.deadline,
            stayStartDate: fields.stayStartDate === undefined && fields.stayEndDate === undefined ? undefined : data.stayStartDate,
            stayEndDate: fields.stayStartDate === undefined && fields.stayEndDate === undefined ? undefined : data.stayEndDate,
            participation: fields.participation,
            lastYearParticipation: fields.lastYearParticipation,
            actualRooms: fields.soldRooms,
            sales: fields.sales,
            redeemed: fields.redeemed,
            cost: fields.cost,
          },
          create: { tenantId: hotel.tenantId, hotelId: hotel.id, externalCode, ...data },
        })
      }
      for (const a of accounts) {
        const ok = a.status === 'OK'
        const data = {
          lastStatus: a.status,
          lastMessage: ok ? null : (a.message ?? `${a.channel}のデータが取得できませんでした`),
          ...(ok ? { lastFetchedAt: now } : {}),
          ...(a.facilityId !== undefined ? { facilityId: a.facilityId } : {}),
          ...(a.passwordExpiresOn !== undefined ? { passwordExpiresOn: a.passwordExpiresOn ? toDate(a.passwordExpiresOn) : null } : {}),
        }
        await tx.otaAccount.upsert({
          where: { hotelId_channel: { hotelId: hotel.id, channel: a.channel } },
          update: data,
          create: { tenantId: hotel.tenantId, hotelId: hotel.id, channel: a.channel, ...data },
        })
        // この取り込みが始まる前の「更新」依頼だけを消す。取り込み中に押し直された依頼は、
        // まだその分を取得していないので残す（update の行ロックで、書き込み中の再押しは確定後に入る）
        await tx.otaAccount.updateMany({
          where: { hotelId: hotel.id, channel: a.channel, refreshRequestedAt: { lte: now } },
          data: { refreshRequestedAt: null },
        })
      }
      return summary
    },
    { timeout: IMPORT_TX_TIMEOUT_MS }
  )
}
