import { prisma } from '../lib/prisma.js'
import { addUtcDays, todayJst } from '../lib/date.js'
import { loadReservationHotel } from './reservationScope.js'
import { buildInventory, historicalGroupWashRates, UNSPECIFIED_GROUP_TYPE, type InventoryReservation } from './inventory.js'

// 在庫表（F-DASH-08）。予約明細・部屋タイプ・販売停止・団体の登録から作る（計算は inventory.ts）

/** 連泊の予約を拾うため、表示の最初の日より前にチェックインした予約もこの日数ぶん見る */
const MAX_NIGHTS_LOOKBACK = 60

const RESERVATION_FIELDS = {
  bookedDate: true,
  checkInDate: true,
  nights: true,
  rooms: true,
  cancelledDate: true,
  roomTypeId: true,
  segment: true,
  individualConfirmed: true,
  groupType: true,
  groupCode: true,
  noShow: true,
} as const

export interface InventoryResult {
  start: string
  days: number
  compareDays: number
  /** 比較時点（今日 − compareDays） */
  compareDate: string
  roomTypes: Array<{ id: string; name: string; code: string; count: number }>
  totalRooms: number
  /** 予約明細が1件も無い（取り込み前） */
  hasReservations: boolean
  /** 団体の種別（表示順。予約がある種別 ＋ 団体の登録にある種別） */
  groupTypes: string[]
  /** 種別ごとの wash 率（過去の実績から。団体の登録に率があればそちらを優先） */
  washRates: Record<string, number>
  rows: ReturnType<typeof buildInventory>
}

export async function getInventoryService(
  hotelId: string,
  startDate: string,
  days: number,
  compareDays: number,
  now: Date = new Date(),
): Promise<InventoryResult> {
  const hotel = await loadReservationHotel(hotelId)
  const start = new Date(`${startDate}T00:00:00Z`)
  const end = addUtcDays(start, days - 1)
  const today = todayJst(now)

  const [roomTypes, closures, stays, history, groups, anyReservation] = await Promise.all([
    prisma.roomType.findMany({
      where: { hotelId, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: { id: true, name: true, code: true, count: true },
    }),
    prisma.roomClosure.findMany({
      where: { hotelId, startDate: { lte: end }, endDate: { gte: start } },
      select: { startDate: true, endDate: true, rooms: true, roomTypeId: true },
    }),
    prisma.reservation.findMany({
      where: { hotelId, checkInDate: { gte: addUtcDays(start, -MAX_NIGHTS_LOOKBACK), lte: end } },
      select: RESERVATION_FIELDS,
    }),
    prisma.reservation.findMany({
      where: { hotelId, segment: 'GROUP', checkInDate: { gte: addUtcDays(today, -365), lt: today } },
      select: RESERVATION_FIELDS,
    }),
    prisma.groupBooking.findMany({
      where: { hotelId, status: { not: 'cancelled' } },
      select: { code: true, groupType: true, washRate: true, stayStartDate: true, stayEndDate: true },
    }),
    prisma.reservation.findFirst({ where: { hotelId }, select: { id: true } }),
  ])

  const historical = historicalGroupWashRates(history as InventoryReservation[], today)
  const groupRateByCode = new Map(groups.filter((g) => g.code && g.washRate != null).map((g) => [g.code as string, g.washRate as number]))
  const washRateOf = (r: InventoryReservation) =>
    (r.groupCode ? groupRateByCode.get(r.groupCode) : undefined) ?? historical.get(r.groupType ?? UNSPECIFIED_GROUP_TYPE) ?? 0

  const rows = buildInventory({
    start,
    days,
    today,
    compareDays,
    totalRooms: hotel.totalRooms,
    roomTypes,
    closures,
    reservations: stays as InventoryReservation[],
    washRateOf,
  })

  const typeSet = new Set<string>()
  for (const g of groups) if (g.groupType && g.stayStartDate <= end && g.stayEndDate >= start) typeSet.add(g.groupType)
  for (const row of rows) for (const key of Object.keys(row.segments)) typeSet.add(key)
  const groupTypes = [...typeSet].sort((a, b) => (a === UNSPECIFIED_GROUP_TYPE ? 1 : b === UNSPECIFIED_GROUP_TYPE ? -1 : a.localeCompare(b, 'ja')))
  for (const row of rows) for (const key of groupTypes) row.segments[key] ??= { booked: 0, wash: 0, expected: 0 }

  return {
    start: startDate,
    days,
    compareDays,
    compareDate: addUtcDays(today, -compareDays).toISOString().slice(0, 10),
    roomTypes,
    totalRooms: hotel.totalRooms,
    hasReservations: anyReservation != null,
    groupTypes,
    washRates: Object.fromEntries(historical),
    rows,
  }
}
