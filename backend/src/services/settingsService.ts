import { Prisma, type Hotel, type MonthlyBudget } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { monthRange } from '../lib/date.js'
import { NotFoundError, BadRequestError, ConflictError } from '../middlewares/errorHandler.js'
import type {
  CreatePriceRankInput,
  UpdateHotelSettingsInput,
  UpsertBudgetsInput,
  CreateCompetitorInput,
  UpdateCompetitorInput,
  CreateRoomTypeInput,
  UpdateRoomTypeInput,
} from '../lib/validators.js'
import { MAX_PRICE_RANKS } from '@hotel-revenue-system/shared/validation'


/**
 * 料金ランク一覧（F-SET-02）
 */
export async function getPriceRanksService(hotelId: string) {
  return prisma.priceRank.findMany({
    where: { hotelId, isActive: true },
    orderBy: { rank: 'asc' },
  })
}

async function lockPriceRankWrites(tx: Prisma.TransactionClient, hotelId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('price-rank-create'), hashtext(${hotelId}))`
}

/**
 * 料金ランク作成。
 *
 * 削除は論理削除（isActive=false）だが @@unique([hotelId, rank]) は残るため、
 * 同じランク番号で作り直すと一意制約違反（409）になっていた。
 * 非アクティブ行が残っている場合は新規作成ではなくその行を復活させる（C-5）。
 */
export async function createPriceRankService(input: CreatePriceRankInput) {
  const hotel = await prisma.hotel.findFirst({ where: { id: input.hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  // 既存確認と作成を直列化し、同じランクの同時作成が一意制約違反（500）にならないようにする
  return prisma.$transaction(async (tx) => {
    await lockPriceRankWrites(tx, input.hotelId)
    const count = await tx.priceRank.count({
      where: { hotelId: input.hotelId, isActive: true },
    })
    if (count >= MAX_PRICE_RANKS) {
      throw new BadRequestError(`料金ランクは最大${MAX_PRICE_RANKS}段階までです`)
    }

    const existing = await tx.priceRank.findUnique({
      where: { hotelId_rank: { hotelId: input.hotelId, rank: input.rank } },
    })

    if (existing) {
      // 有効な行が既にある場合だけ重複エラー。論理削除済みなら入力値で上書きして復活させる
      if (existing.isActive) {
        throw new ConflictError(`ランク${input.rank}は既に登録されています`)
      }
      return tx.priceRank.update({
        where: { id: existing.id },
        data: { ...input, tenantId: hotel.tenantId, isActive: true },
      })
    }

    return tx.priceRank.create({
      data: { ...input, tenantId: hotel.tenantId },
    })
  })
}

/**
 * 料金ランク更新
 */
export async function updatePriceRankService(
  id: string,
  hotelId: string,
  data: Partial<Omit<CreatePriceRankInput, 'hotelId' | 'rank'>>
) {
  return prisma.$transaction(async (tx) => {
    // 作成・復活と同じ鍵で直列化し、監査ログの更新前をロック取得後に読む
    await lockPriceRankWrites(tx, hotelId)
    // hotelId 条件を含めることでテナント越えの参照・更新を防ぐ
    const before = await tx.priceRank.findFirst({ where: { id, hotelId } })
    if (!before) throw new NotFoundError('料金ランク')

    const result = await tx.priceRank.updateMany({
      where: { id, hotelId },
      data,
    })
    if (result.count === 0) throw new NotFoundError('料金ランク')

    const after = await tx.priceRank.findUnique({ where: { id } })
    if (!after) throw new NotFoundError('料金ランク')
    return { before, after }
  })
}

/**
 * 料金ランク削除（論理削除）
 *
 * 監査ログに tenantId と oldValue を残すため、削除前の行を返す（S-6）。
 */
export async function deletePriceRankService(id: string, hotelId: string) {
  return prisma.$transaction(async (tx) => {
    await lockPriceRankWrites(tx, hotelId)
    const before = await tx.priceRank.findFirst({ where: { id, hotelId } })
    if (!before) throw new NotFoundError('料金ランク')

    const result = await tx.priceRank.updateMany({
      where: { id, hotelId },
      data: { isActive: false },
    })
    if (result.count === 0) throw new NotFoundError('料金ランク')

    return before
  })
}

/**
 * ホテル設定更新（名称・住所・連絡先・部屋数・週末定義 — F-SET-01）
 */
export async function updateHotelSettingsService(id: string, data: UpdateHotelSettingsInput) {
  return prisma.$transaction(async (tx) => {
    // 監査ログへ渡す更新前は、ほかの設定更新を待ったあとの値にする
    const rows = await tx.$queryRaw<Hotel[]>`
      SELECT * FROM "Hotel" WHERE "id" = ${id} AND "isActive" = true FOR UPDATE
    `
    const before = rows[0]
    if (!before) throw new NotFoundError('ホテル')

    // 片方だけの更新でも、保存後の都道府県コードと市区町村コードが食い違わないようにする
    const prefectureCode = data.prefectureCode === undefined ? before.prefectureCode : data.prefectureCode
    const municipalityCode = data.municipalityCode === undefined ? before.municipalityCode : data.municipalityCode
    const touchesLocation = data.prefectureCode !== undefined || data.municipalityCode !== undefined
    if (touchesLocation && prefectureCode && municipalityCode && !municipalityCode.startsWith(prefectureCode)) {
      throw new BadRequestError('市区町村コードの先頭2桁が都道府県コードと一致しません', [
        { field: 'municipalityCode', message: '市区町村コードの先頭2桁が都道府県コードと一致しません' },
      ])
    }

    const after = await tx.hotel.update({
      where: { id },
      data,
    })

    return { before, after }
  })
}

// ======================================
// 月次予算（N-1 / F-SET-04）
// ======================================

const MONTHS_IN_YEAR = 12

/** 年間予算の1か月ぶん。行が無い月は budget=null で返す（フロントで「未登録」を区別するため） */
export interface BudgetYearMonth {
  month: number
  budget: MonthlyBudget | null
}

/**
 * 指定年の月次予算を1〜12月ぶん返す（N-1）。
 * 未登録の月も必ず要素として含め、budget を null にする。
 */
async function getMonthlyBudgets(
  db: Prisma.TransactionClient | typeof prisma,
  hotelId: string,
  year: number
): Promise<{ hotelId: string; year: number; months: BudgetYearMonth[] }> {
  const rows = await db.monthlyBudget.findMany({
    where: { hotelId, year },
    orderBy: { month: 'asc' },
  })
  const byMonth = new Map(rows.map((r) => [r.month, r]))

  return {
    hotelId,
    year,
    months: Array.from({ length: MONTHS_IN_YEAR }, (_, i) => ({
      month: i + 1,
      budget: byMonth.get(i + 1) ?? null,
    })),
  }
}

export async function getMonthlyBudgetsService(
  hotelId: string,
  year: number
): Promise<{ hotelId: string; year: number; months: BudgetYearMonth[] }> {
  return getMonthlyBudgets(prisma, hotelId, year)
}

/**
 * 予算室数を補完する（N-1）。
 *
 * ダッシュボードの年度累計比較（dashboardService.aggregateBudgets）は budgetRooms を
 * 使って予算ADR・予算稼働率を再計算する。UI は売上・ADR・稼働率しか入力しないため、
 * 室数が未指定なら「客室数 × 予算稼働率 × 月日数」で導出しておかないと
 * 年度累計の比較対象が null になってしまう。
 */
export function deriveBudgetRooms(
  input: { budgetRooms?: number | null; budgetOccupancy?: number | null },
  totalRooms: number,
  daysInMonth: number
): number | null {
  if (input.budgetRooms != null) return input.budgetRooms
  if (input.budgetOccupancy == null) return null
  return Math.round(totalRooms * input.budgetOccupancy * daysInMonth)
}

/** 前年実績側の室数も同じ考え方で補完する */
export function deriveLastYearRooms(
  input: { lastYearRooms?: number | null; lastYearOccupancy?: number | null },
  totalRooms: number,
  daysInMonth: number
): number | null {
  if (input.lastYearRooms != null) return input.lastYearRooms
  if (input.lastYearOccupancy == null) return null
  return Math.round(totalRooms * input.lastYearOccupancy * daysInMonth)
}

/**
 * 年単位の月次予算を一括 upsert する（N-1）。
 *
 * 監査ログ用に更新前の全12か月ぶんを before として返す。
 * 送られなかった月は削除せずそのまま残す（部分更新を許す）。
 */
export async function upsertMonthlyBudgetsService(input: UpsertBudgetsInput) {
  const hotel = await prisma.hotel.findFirst({
    where: { id: input.hotelId, isActive: true },
  })
  if (!hotel) throw new NotFoundError('ホテル')

  const rows = input.months.map((m) => {
    const { daysInMonth } = monthRange(input.year, m.month)
    return {
      month: m.month,
      values: {
        budgetRevenue: m.budgetRevenue ?? null,
        budgetAdr: m.budgetAdr ?? null,
        budgetOccupancy: m.budgetOccupancy ?? null,
        budgetGuests: m.budgetGuests ?? null,
        budgetRooms: deriveBudgetRooms(m, hotel.totalRooms, daysInMonth),
        lastYearRevenue: m.lastYearRevenue ?? null,
        lastYearAdr: m.lastYearAdr ?? null,
        lastYearOccupancy: m.lastYearOccupancy ?? null,
        lastYearGuests: m.lastYearGuests ?? null,
        lastYearRooms: deriveLastYearRooms(m, hotel.totalRooms, daysInMonth),
      },
    }
  })

  // 12件までの upsert を1トランザクションにまとめ、初期設定シートの取り込みと同じ鍵で直列化する
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('budget-write'), hashtext(${input.hotelId}))`
    const before = await getMonthlyBudgets(tx, input.hotelId, input.year)
    for (const { month, values } of rows) {
      await tx.monthlyBudget.upsert({
        where: {
          hotelId_year_month: { hotelId: input.hotelId, year: input.year, month },
        },
        update: values,
        create: {
          hotelId: input.hotelId,
          tenantId: hotel.tenantId,
          year: input.year,
          month,
          ...values,
        },
      })
    }
    const after = await getMonthlyBudgets(tx, input.hotelId, input.year)
    return { tenantId: hotel.tenantId, before, after }
  })
}

// ======================================
// 競合ホテル（N-2 / F-SET-03）
// ======================================

/** 1ホテルあたりに登録できる競合の上限（F-SET-03: 最大5社） */
export const MAX_COMPETITORS = 5

// 収集設定の予約キーは保存時だけ使用。旧 inactive 行（印なし）は論理削除。
// API の URL スキーマは OTA 名の許可リストで、予約キーを受け付けない。
const registered = {
  OR: [{ isActive: true }, { otaUrls: { path: ['_collectionPaused'], equals: true } }],
} satisfies Prisma.CompetitorWhereInput

function publicCompetitor<T extends { otaUrls: Prisma.JsonValue }>(row: T) {
  if (!row.otaUrls || typeof row.otaUrls !== 'object' || Array.isArray(row.otaUrls)) return row
  const urls = { ...row.otaUrls }
  delete urls._collectionPaused
  return { ...row, otaUrls: Object.keys(urls).length ? urls : null }
}

export async function getCompetitorsService(hotelId: string, includePaused = false) {
  const rows = await prisma.competitor.findMany({
    where: { hotelId, ...(includePaused ? registered : { isActive: true }) },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  })
  return rows.map(publicCompetitor)
}

async function lockCompetitors(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('competitor-create'), hashtext(${hotelId}))`
}

/** 有効な競合の名前は、価格取り込みと初期設定シートのキーなので重複させない */
async function ensureCompetitorNameFree(
  tx: Prisma.TransactionClient,
  hotelId: string,
  name: string,
  excludeId?: string
): Promise<void> {
  const duplicate = await tx.competitor.findFirst({
    where: { hotelId, name, isActive: true, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { id: true },
  })
  if (duplicate) {
    throw new BadRequestError('同じ名前の競合ホテルが登録されています', [
      { field: 'name', message: `競合ホテル「${name}」は既に登録されています` },
    ])
  }
}

/**
 * 競合ホテル作成（N-2）。
 * 有効な競合が上限（5社）に達している場合は 400 を返す。
 */
export async function createCompetitorService(input: CreateCompetitorInput) {
  const hotel = await prisma.hotel.findFirst({ where: { id: input.hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  // 件数確認と作成を1トランザクションにまとめ、同時リクエストで上限を超えないようにする。
  // Serializable でも上限超過は防げるが、負けた側が serialization failure（500）になる。
  // ホテル単位の advisory lock で直列化し、後から来た側は通常の上限エラー（400）を返す（R-3）
  return prisma.$transaction(async (tx) => {
    await lockCompetitors(tx, input.hotelId)
    await ensureCompetitorNameFree(tx, input.hotelId, input.name)
    const count = await tx.competitor.count({
      where: { hotelId: input.hotelId, isActive: true },
    })
    if (count >= MAX_COMPETITORS) {
      throw new BadRequestError(
        `競合ホテルは最大${MAX_COMPETITORS}件までです。別の競合の収集を停止してから追加してください`
      )
    }

    return tx.competitor.create({
      data: {
        hotelId: input.hotelId,
        tenantId: hotel.tenantId,
        name: input.name,
        address: input.address ?? null,
        category: input.category ?? null,
        otaUrls: input.otaUrls ?? undefined,
      },
    })
  })
}

/**
 * 競合ホテル更新（N-2）。
 * hotelId 条件を必ず含めてテナント越えの参照・更新を防ぐ（settingsService の既存パターン）。
 */
export async function updateCompetitorService(
  id: string,
  hotelId: string,
  input: UpdateCompetitorInput
) {
  return changeCompetitor(id, hotelId, input)
}

// null は削除。停止・再開や URL 変更を同一トランザクションで行う。
async function changeCompetitor(id: string, hotelId: string, input: UpdateCompetitorInput | null) {
  return prisma.$transaction(async tx => {
    await lockCompetitors(tx, hotelId)
    const row = await tx.competitor.findFirst({ where: { id, hotelId, ...registered } })
    if (!row) throw new NotFoundError('競合ホテル')
    const before = publicCompetitor(row)
    const paused = input !== null && (input.collectionPaused ?? !row.isActive)
    const isActive = input !== null && !paused
    if (isActive) await ensureCompetitorNameFree(tx, hotelId, input?.name ?? row.name, id)
    if (isActive && !row.isActive) {
      const count = await tx.competitor.count({ where: { hotelId, isActive: true } })
      if (count >= MAX_COMPETITORS) throw new BadRequestError('価格比較の上限です。別の競合の収集を停止してから再開してください')
    }
    const urls = (input?.otaUrls === undefined ? before.otaUrls : input.otaUrls) as Record<string, string | null> | null
    const updated = await tx.competitor.update({
      where: { id, hotelId, tenantId: row.tenantId },
      data: {
        name: input?.name, address: input?.address, category: input?.category,
        isActive, otaUrls: paused ? { ...urls, _collectionPaused: true } : urls ?? Prisma.DbNull,
      },
    })
    return { before, after: publicCompetitor(updated) }
  })
}

// 削除しても価格履歴は保持する。停止フラグは残さない。
export async function deleteCompetitorService(id: string, hotelId: string) {
  return (await changeCompetitor(id, hotelId, null)).before
}

// ======================================
// 部屋タイプ（#81）
// ======================================

/**
 * 部屋タイプ一覧（有効なもののみ、表示順）
 */
export async function getRoomTypesService(hotelId: string) {
  return prisma.roomType.findMany({
    where: { hotelId, isActive: true },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  })
}

/**
 * 部屋タイプ作成。
 * 削除は論理削除だが @@unique([hotelId, code]) は残るため、料金ランク（C-5）と同じく
 * 削除済みの同じコードがあれば入力値で上書きして復活させる。
 */
export async function createRoomTypeService(input: CreateRoomTypeInput) {
  const hotel = await prisma.hotel.findFirst({ where: { id: input.hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  const data = {
    name: input.name,
    code: input.code,
    capacity: input.capacity,
    count: input.count,
    sortOrder: input.sortOrder ?? 0,
  }
  // 既存確認と作成を直列化し、同じコードの同時作成が一意制約違反（500）にならないようにする
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-type-create'), hashtext(${input.hotelId}))`
    const existing = await tx.roomType.findUnique({
      where: { hotelId_code: { hotelId: input.hotelId, code: input.code } },
    })
    if (existing?.isActive) {
      throw new ConflictError(`コード「${input.code}」の部屋タイプは既に登録されています`)
    }

    if (existing) {
      return tx.roomType.update({
        where: { id: existing.id },
        data: { ...data, tenantId: hotel.tenantId, isActive: true },
      })
    }
    return tx.roomType.create({
      data: { ...data, hotelId: input.hotelId, tenantId: hotel.tenantId },
    })
  })
}

/**
 * 部屋タイプ更新。hotelId 条件を必ず含めてテナント越えを防ぐ
 */
export async function updateRoomTypeService(id: string, hotelId: string, input: UpdateRoomTypeInput) {
  // 作成・復活と同じ鍵で直列化し、別行の同時変更が一意制約違反（500）にならないようにする
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-type-create'), hashtext(${hotelId}))`
    const before = await tx.roomType.findFirst({ where: { id, hotelId, isActive: true } })
    if (!before) throw new NotFoundError('部屋タイプ')

    if (input.code !== undefined && input.code !== before.code) {
      const clash = await tx.roomType.findUnique({
        where: { hotelId_code: { hotelId, code: input.code } },
      })
      if (clash) {
        throw new ConflictError(`コード「${input.code}」の部屋タイプは既に登録されています（削除済みを含む）`)
      }
    }

    const result = await tx.roomType.updateMany({ where: { id, hotelId, isActive: true }, data: input })
    if (result.count === 0) throw new NotFoundError('部屋タイプ')

    const after = await tx.roomType.findUnique({ where: { id } })
    if (!after) throw new NotFoundError('部屋タイプ')
    return { before, after }
  })
}

/**
 * 部屋タイプ削除（論理削除。部屋タイプ別の実績・推奨の履歴を残すため）
 */
export async function deleteRoomTypeService(id: string, hotelId: string) {
  // 削除済み行の復活やコード変更と直列化し、確認だけが古い状態で行われないようにする
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-type-create'), hashtext(${hotelId}))`
    const before = await tx.roomType.findFirst({ where: { id, hotelId, isActive: true } })
    if (!before) throw new NotFoundError('部屋タイプ')

    const result = await tx.roomType.updateMany({
      where: { id, hotelId, isActive: true },
      data: { isActive: false },
    })
    if (result.count === 0) throw new NotFoundError('部屋タイプ')
    return before
  })
}
