import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { loadReservationHotel, soldReservationWhere } from './reservationScope.js'
import { todayJst } from '../lib/date.js'
import { ApiError, BadRequestError, NotFoundError } from '../middlewares/errorHandler.js'
import type { GroupBookingInput, GroupBookingsQuery, ImportGroupBookingsInput } from '../lib/validators.js'
import { IMPORT_TX_TIMEOUT_MS, loadImportHotel, RowErrors, toDate } from './imports/importKit.js'
import { historicalGroupWashRates, UNSPECIFIED_GROUP_TYPE, type InventoryReservation } from './inventory.js'

// 団体（はいむるぶし導入計画 P1-4 — ヒアリング ID19〜30）。
// 団体の登録（ブロック室数・種別・代理店・確度・wash 率）と、予約明細の団体コードで照合した実予約（ピックアップ）を並べる。
// はいむるぶしはブロックしない（登録の室数＝実予約の室数でよい）。wash 率が未設定なら、同じ種別の過去の取消の率を使う（在庫表と同じ）。

const DAY_MS = 86_400_000
const iso = (d: Date) => d.toISOString().slice(0, 10)

const GROUP_SELECT = {
  id: true,
  tenantId: true,
  hotelId: true,
  code: true,
  name: true,
  groupType: true,
  agent: true,
  stayStartDate: true,
  stayEndDate: true,
  rooms: true,
  guests: true,
  certainty: true,
  washRate: true,
  notes: true,
  status: true,
} as const

type GroupRow = {
  id: string
  tenantId: string
  hotelId: string
  code: string | null
  name: string
  groupType: string | null
  agent: string | null
  stayStartDate: Date
  stayEndDate: Date
  rooms: number
  guests: number | null
  certainty: number | null
  washRate: number | null
  notes: string | null
  status: string
}

export interface GroupPickup {
  /** 実予約の室数（未取消。泊ごとの最大＝1泊あたりの室数） */
  pickedUpRooms: number
  /** 実予約の室泊（未取消） */
  pickedUpRoomNights: number
  /** 取り消された室泊 */
  cancelledRoomNights: number
  revenue: number
}

/** 団体コードごとの実予約の集計（純関数） */
export function pickupByGroupCode(
  rows: Array<{ groupCode: string | null; checkInDate: Date; nights: number; rooms: number; revenue: number | null; cancelledDate: Date | null }>
): Map<string, GroupPickup> {
  const result = new Map<string, GroupPickup & { perNight: Map<number, number> }>()
  for (const r of rows) {
    if (!r.groupCode) continue
    const acc = result.get(r.groupCode) ?? { pickedUpRooms: 0, pickedUpRoomNights: 0, cancelledRoomNights: 0, revenue: 0, perNight: new Map() }
    if (r.cancelledDate) acc.cancelledRoomNights += r.rooms * r.nights
    else {
      acc.pickedUpRoomNights += r.rooms * r.nights
      acc.revenue += r.revenue ?? 0
      for (let i = 0; i < r.nights; i++) {
        const t = r.checkInDate.getTime() + i * DAY_MS
        acc.perNight.set(t, (acc.perNight.get(t) ?? 0) + r.rooms)
      }
    }
    result.set(r.groupCode, acc)
  }
  return new Map(
    [...result].map(([code, { perNight, ...rest }]) => [code, { ...rest, pickedUpRooms: Math.max(0, ...perNight.values()) }])
  )
}

function toView(g: GroupRow, pickup: GroupPickup | undefined, historicalRate: number | undefined) {
  const nights = Math.max(1, Math.round((g.stayEndDate.getTime() - g.stayStartDate.getTime()) / DAY_MS))
  const effectiveWashRate = g.washRate ?? historicalRate ?? 0
  const picked = pickup?.pickedUpRooms ?? 0
  return {
    id: g.id,
    hotelId: g.hotelId,
    code: g.code,
    name: g.name,
    groupType: g.groupType,
    agent: g.agent,
    stayStartDate: iso(g.stayStartDate),
    stayEndDate: iso(g.stayEndDate),
    nights,
    rooms: g.rooms,
    guests: g.guests,
    certainty: g.certainty,
    washRate: g.washRate,
    /** 使う wash 率（登録の率 → 同じ種別の過去の率 → 0） */
    effectiveWashRate,
    washRateSource: g.washRate != null ? 'registered' : historicalRate != null ? 'historical' : 'none',
    notes: g.notes,
    status: g.status,
    pickup: pickup ?? { pickedUpRooms: 0, pickedUpRoomNights: 0, cancelledRoomNights: 0, revenue: 0 },
    /** ブロックの残り（ブロック − 実予約。ブロックしない施設では 0 前後） */
    remainingBlock: Math.max(0, g.rooms - picked),
    /** 想定室数（1泊あたり）= 実予約（無ければブロック）×（1 − wash 率） */
    expectedRooms: Math.round((picked || g.rooms) * (1 - effectiveWashRate)),
  }
}

type GroupBookingDb = Prisma.TransactionClient | typeof prisma

async function loadHotel(db: GroupBookingDb, hotelId: string) {
  const hotel = await db.hotel.findFirst({ where: { id: hotelId, isActive: true }, select: { id: true, tenantId: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  return hotel
}

async function historicalRates(hotelId: string) {
  const today = todayJst()
  const history = await prisma.reservation.findMany({
    where: { hotelId, segment: 'GROUP', checkInDate: { gte: new Date(today.getTime() - 365 * DAY_MS), lt: today } },
    select: { bookedDate: true, checkInDate: true, nights: true, rooms: true, cancelledDate: true, roomTypeId: true, segment: true, groupType: true, groupCode: true, noShow: true },
  })
  return historicalGroupWashRates(history as InventoryReservation[], today)
}

/** 一覧（既定は今日の30日前以降に泊まる団体）。実予約と使う wash 率をつける */
export async function listGroupBookingsService(q: GroupBookingsQuery) {
  const from = q.from ? toDate(q.from) : new Date(todayJst().getTime() - 30 * DAY_MS)
  const groups = await prisma.groupBooking.findMany({
    where: { hotelId: q.hotelId, stayEndDate: { gte: from }, ...(q.to ? { stayStartDate: { lte: toDate(q.to) } } : {}) },
    orderBy: [{ stayStartDate: 'asc' }, { createdAt: 'asc' }],
    select: GROUP_SELECT,
  })
  const codes = groups.map((g) => g.code).filter((c): c is string => c != null)
  // 実予約は販売室数に数える予約だけ（ハウスユースは数えない。COMP はホテルの設定 — A-01）
  const { compCountsAsSold } = await loadReservationHotel(q.hotelId)
  const [reservations, rates] = await Promise.all([
    codes.length > 0
      ? prisma.reservation.findMany({
          where: { hotelId: q.hotelId, groupCode: { in: codes }, ...soldReservationWhere(compCountsAsSold) },
          select: { groupCode: true, checkInDate: true, nights: true, rooms: true, revenue: true, cancelledDate: true },
        })
      : Promise.resolve([]),
    historicalRates(q.hotelId),
  ])
  const pickup = pickupByGroupCode(reservations)
  const groupTypes = [...new Set([...groups.map((g) => g.groupType).filter((t): t is string => !!t), ...rates.keys()])]
  return {
    groups: groups.map((g) => toView(g, g.code ? pickup.get(g.code) : undefined, rates.get(g.groupType ?? UNSPECIFIED_GROUP_TYPE))),
    historicalWashRates: Object.fromEntries(rates),
    groupTypes: groupTypes.filter((t) => t !== UNSPECIFIED_GROUP_TYPE).sort((a, b) => a.localeCompare(b, 'ja')),
  }
}

function data(input: Omit<GroupBookingInput, 'hotelId'>) {
  return {
    code: input.code ?? null,
    name: input.name,
    groupType: input.groupType ?? null,
    agent: input.agent ?? null,
    stayStartDate: toDate(input.stayStartDate),
    stayEndDate: toDate(input.stayEndDate),
    rooms: input.rooms,
    guests: input.guests ?? null,
    certainty: input.certainty ?? null,
    washRate: input.washRate ?? null,
    notes: input.notes ?? null,
    ...(input.status ? { status: input.status } : {}),
  }
}

async function ensureCodeFree(db: GroupBookingDb, hotelId: string, code: string | null | undefined, excludeId?: string) {
  if (!code) return
  const dup = await db.groupBooking.findFirst({ where: { hotelId, code, ...(excludeId ? { id: { not: excludeId } } : {}) }, select: { id: true } })
  if (dup) throw new BadRequestError('同じ団体コードの団体が登録されています', [{ field: 'code', message: `団体コード ${code} は登録済みです` }])
}

async function lockGroupBookings(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('group-booking-write'), hashtext(${hotelId}))`
}

export async function createGroupBookingService(input: GroupBookingInput) {
  return prisma.$transaction(async (tx) => {
    // コードの確認と作成を直列化し、同じ団体コードの同時作成が一意制約違反（500）にならないようにする
    await lockGroupBookings(tx, input.hotelId)
    const hotel = await loadHotel(tx, input.hotelId)
    await ensureCodeFree(tx, hotel.id, input.code)
    return tx.groupBooking.create({ data: { tenantId: hotel.tenantId, hotelId: hotel.id, ...data(input) }, select: GROUP_SELECT })
  })
}

async function findGroup(db: GroupBookingDb, id: string, hotelId: string) {
  const found = await db.groupBooking.findFirst({ where: { id, hotelId }, select: GROUP_SELECT })
  if (!found) throw new NotFoundError('団体')
  return found
}

export async function updateGroupBookingService(id: string, input: GroupBookingInput) {
  return prisma.$transaction(async (tx) => {
    // 作成・削除・取得PCからの取り込みと同じ鍵に載せ、確認した行やコードが書き込みまでに変わらないようにする
    await lockGroupBookings(tx, input.hotelId)
    const before = await findGroup(tx, id, input.hotelId)
    await ensureCodeFree(tx, input.hotelId, input.code, id)
    const after = await tx.groupBooking.update({ where: { id }, data: data(input), select: GROUP_SELECT })
    return { before, after }
  })
}

export async function deleteGroupBookingService(id: string, hotelId: string) {
  return prisma.$transaction(async (tx) => {
    await lockGroupBookings(tx, hotelId)
    const found = await findGroup(tx, id, hotelId)
    await tx.groupBooking.delete({ where: { id } })
    return found
  })
}

/** 取得 PC からの取り込み。団体コードで作成・更新する（送らなかった団体は消さない — PMS で消えた団体は取消の状態で送る） */
export async function importGroupBookingsService(input: ImportGroupBookingsInput) {
  const hotel = await loadImportHotel(input.hotelId)
  const errors = new RowErrors()
  input.rows.forEach((row, index) => errors.duplicate(index, 'code', row.code, `団体コード ${row.code}`))
  errors.throwIfAny()
  const loadKnownCodes = async (db: GroupBookingDb) => {
    const existing = await db.groupBooking.findMany({
      where: { hotelId: hotel.id, code: { in: input.rows.map((r) => r.code) } },
      select: { code: true },
    })
    return new Set(existing.map((e) => e.code).filter((code): code is string => code != null))
  }
  const summaryFor = (known: Set<string>, dryRun: boolean) => ({
    tenantId: hotel.tenantId,
    dryRun,
    total: input.rows.length,
    created: input.rows.filter((r) => !known.has(r.code)).length,
    updated: input.rows.filter((r) => known.has(r.code)).length,
  })
  if (input.dryRun) return summaryFor(await loadKnownCodes(prisma), true)
  try {
    return await prisma.$transaction(async (tx) => {
      // 画面からの作成・更新と同じ鍵で直列化する。upsert でも、通常の insert/update と
      // 同時に走ると同じ団体コードで一意制約違反になりうる
      await lockGroupBookings(tx, hotel.id)
      // 件数の確認もロックの内側でやり直す。ロック待ちの間に同じ団体が作られると、
      // 待つ前に読んだ件数では作成・更新の内訳が実際の upsert とずれる
      const known = await loadKnownCodes(tx)
      for (const row of input.rows) {
        const d = data(row)
        await tx.groupBooking.upsert({
          where: { hotelId_code: { hotelId: hotel.id, code: row.code } },
          update: d,
          create: { tenantId: hotel.tenantId, hotelId: hotel.id, ...d },
        })
      }
      return summaryFor(known, false)
    }, { timeout: IMPORT_TX_TIMEOUT_MS })
  } catch (error) {
    // ロック待ちを含めて時間切れになった場合は、取得PCが再送できるよう一時的な失敗として返す
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2028') {
      throw new ApiError(503, '他の取り込みや更新で混み合っています。時間をおいて再送してください')
    }
    throw error
  }
}
