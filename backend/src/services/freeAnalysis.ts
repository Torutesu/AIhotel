import type { ReservationSegment } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { monthRange } from '../lib/date.js'
import { loadReservationHotel, soldReservationWhere } from './reservationScope.js'
import { closedRoomsOn, loadRoomClosures, loadSellableRooms, type ClosureSpan } from './capacity.js'
import type { FreeAnalysisQuery } from '../lib/validators.js'
import { GUEST_SEGMENTS, LEAD_WINDOWS, guestSegment, type ReservationRecord } from './reservationAnalysis.js'

// フリー分析（D-13 — 分析タブ）。予約明細の対象月の泊を、選んだ1〜2つの軸で分けて集計する。
// 軸: チャネル・予約期間（リードタイム）・利用人数・曜日・日付（日付は軸1だけ）・部屋タイプ・個人/団体。
// 取消の予約は数えない。稼働率と REV-Per の分母は「客室数 × その区分の日数」（曜日・日付ならその日数、ほかは月の日数）。
// 部屋タイプの軸ではそのタイプの販売可能室数で割る。登録の無いコードは分母が分からないので稼働率・REV-Perは null。
// 室料のない予約は ADR・REV-Per・室料売上から外す（室料のある予約が1件も無ければ null）。純関数 aggregateFree をテストで固定する

const DAY_MS = 86_400_000
const WEEKDAYS = ['月', '火', '水', '木', '金', '土', '日'] as const
/** チャネルは上位10社＋その他（需要構成のチャネル別と同じ） */
const TOP_CHANNELS = 10
const OTHER_CHANNEL = 'その他'
const UNKNOWN_CHANNEL = 'チャネル不明'
const UNKNOWN_ROOM_TYPE = '部屋タイプ不明'
const SEGMENT_LABELS: Record<ReservationSegment, string> = { INDIVIDUAL: '個人', GROUP: '団体' }

type Axis = FreeAnalysisQuery['axis1']
type Metric = FreeAnalysisQuery['metric']
export type FreeRecord = Pick<ReservationRecord, 'bookedDate' | 'checkInDate' | 'nights' | 'rooms' | 'guests' | 'revenue' | 'cancelledDate'> & {
  channel: string | null
  roomTypeCode: string | null
  segment: ReservationSegment
  roomType?: { name: string; code: string } | null
}
/** 部屋タイプの軸の稼働率・REV-Perの分母。分からなければ null */
export type RoomTypeCapacityOf = (roomTypeCode: string, date: Date) => number | null

const iso = (d: Date) => d.toISOString().slice(0, 10)
const weekdayOf = (d: Date) => WEEKDAYS[(d.getUTCDay() + 6) % 7]
const leadOf = (r: FreeRecord) => {
  const lead = Math.max(0, Math.round((r.checkInDate.getTime() - r.bookedDate.getTime()) / DAY_MS))
  return LEAD_WINDOWS.find((w) => lead >= w.min && lead <= w.max)!.label
}

// 取り込みは部屋タイプコードの大文字小文字を区別せずにマスタへ結びつける。集計でも同じコードにそろえる
const normalizeRoomTypeCode = (code: string | null | undefined) => code?.trim().toUpperCase() || null
const roomTypeKeyOf = (r: FreeRecord) => normalizeRoomTypeCode(r.roomType?.code) ?? normalizeRoomTypeCode(r.roomTypeCode) ?? UNKNOWN_ROOM_TYPE
const roomTypeLabelOf = (r: FreeRecord, key: string) => {
  if (key === UNKNOWN_ROOM_TYPE) return key
  const name = r.roomType?.name.trim()
  return name ? `${name}（${key}）` : key
}

interface Cell {
  roomNights: number
  revenue: number
  pricedRoomNights: number
  reservations: Set<FreeRecord>
  days: Set<number>
}

export function aggregateFree(
  rows: FreeRecord[],
  q: Pick<FreeAnalysisQuery, 'axis1' | 'axis2' | 'metric'>,
  start: Date,
  end: Date,
  sellableOf: (date: Date) => number,
  roomTypeCapacityOf?: RoomTypeCapacityOf
) {
  // チャネルの上位（室数の多い順）
  const channelRooms = new Map<string, number>()
  const roomTypeRooms = new Map<string, number>()
  const roomTypeLabels = new Map<string, string>()
  const nights: Array<{ r: FreeRecord; d: Date }> = []
  for (const r of rows) {
    if (r.cancelledDate) continue
    for (let n = 0; n < r.nights; n++) {
      const d = new Date(r.checkInDate.getTime() + n * DAY_MS)
      if (d < start || d >= end) continue
      nights.push({ r, d })
      const ch = r.channel?.trim() || UNKNOWN_CHANNEL
      channelRooms.set(ch, (channelRooms.get(ch) ?? 0) + r.rooms)
      const rt = roomTypeKeyOf(r)
      roomTypeRooms.set(rt, (roomTypeRooms.get(rt) ?? 0) + r.rooms)
      const label = roomTypeLabelOf(r, rt)
      // 同じコードでも、登録前の明細はコードだけ・登録後は名前つきで残る。名前のある表示を優先する
      if (!roomTypeLabels.has(rt) || (roomTypeLabels.get(rt) === rt && label !== rt)) roomTypeLabels.set(rt, label)
    }
  }
  const ranked = [...channelRooms.entries()].sort((a, b) => b[1] - a[1]).map(([c]) => c)
  const rankedRoomTypes = [...roomTypeRooms.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'ja')).map(([rt]) => rt)
  const topChannels = new Set(ranked.slice(0, TOP_CHANNELS))
  const keyOf = (axis: Axis, r: FreeRecord, d: Date): string => {
    switch (axis) {
      case 'channel': {
        const ch = r.channel?.trim() || UNKNOWN_CHANNEL
        return topChannels.has(ch) ? ch : OTHER_CHANNEL
      }
      case 'booking':
        return leadOf(r)
      case 'guests':
        return guestSegment(r)
      case 'roomType':
        return roomTypeKeyOf(r)
      case 'segment':
        return SEGMENT_LABELS[r.segment]
      case 'dayofweek':
        return weekdayOf(d)
      case 'date':
        return iso(d)
    }
  }
  const order = (axis: Axis, present: Set<string>): string[] => {
    const all =
      axis === 'channel'
        ? [...ranked.filter((c) => topChannels.has(c)), OTHER_CHANNEL]
        : axis === 'booking'
          ? LEAD_WINDOWS.map((w) => w.label)
          : axis === 'guests'
            ? [...GUEST_SEGMENTS]
            : axis === 'roomType'
              ? rankedRoomTypes
              : axis === 'segment'
                ? Object.values(SEGMENT_LABELS)
                : axis === 'dayofweek'
                  ? [...WEEKDAYS]
                  : [...present].sort()
    return all.filter((k) => present.has(k))
  }

  const cells = new Map<string, Cell>()
  const keys1 = new Set<string>()
  const keys2 = new Set<string>()
  for (const { r, d } of nights) {
    const k1 = keyOf(q.axis1, r, d)
    const k2 = q.axis2 ? keyOf(q.axis2, r, d) : ''
    keys1.add(k1)
    if (q.axis2) keys2.add(k2)
    const id = `${k1}\u0000${k2}`
    const cell = cells.get(id) ?? { roomNights: 0, revenue: 0, pricedRoomNights: 0, reservations: new Set(), days: new Set() }
    cell.roomNights += r.rooms
    if (r.revenue != null) {
      cell.revenue += r.revenue / r.nights
      cell.pricedRoomNights += r.rooms
    }
    cell.reservations.add(r)
    cell.days.add(d.getTime())
    cells.set(id, cell)
  }

  // 稼働率・REV-Per の分母: 販売可能室数（故障・休館を除く — 表示ルール A-01・A-03）を、
  // 曜日・日付の軸があればその区分の月内の日だけ足す。部屋タイプの軸ではタイプごとの分母を使う
  const dayAxis = q.axis1 === 'dayofweek' || q.axis1 === 'date' ? 'axis1' : q.axis2 === 'dayofweek' ? 'axis2' : null
  const roomTypeAxis = q.axis1 === 'roomType' ? 'axis1' : q.axis2 === 'roomType' ? 'axis2' : null
  const capacityFor = (k1: string, k2: string): number | null => {
    const axis = dayAxis === 'axis1' ? q.axis1 : dayAxis === 'axis2' ? q.axis2 : null
    const key = dayAxis === 'axis1' ? k1 : k2
    const roomTypeKey = roomTypeAxis === 'axis1' ? k1 : roomTypeAxis === 'axis2' ? k2 : null
    let total = 0
    for (let t = start.getTime(); t < end.getTime(); t += DAY_MS) {
      const d = new Date(t)
      if (axis === 'date' && iso(d) !== key) continue
      if (axis === 'dayofweek' && weekdayOf(d) !== key) continue
      if (roomTypeKey != null) {
        const capacity = roomTypeCapacityOf?.(roomTypeKey, d)
        if (capacity == null) return null
        total += capacity
      } else {
        total += sellableOf(d)
      }
    }
    return total
  }
  const valueOf = (metric: Metric, cell: Cell | undefined, capacity: number | null): number | null => {
    if (!cell) return metric === 'adr' || ((metric === 'occupancy' || metric === 'revpar') && (capacity == null || capacity <= 0)) ? null : 0
    const priced = cell.pricedRoomNights > 0
    switch (metric) {
      case 'rooms':
        return cell.roomNights
      case 'occupancy':
        return capacity != null && capacity > 0 ? Math.round((cell.roomNights / capacity) * 1000) / 10 : null
      case 'adr':
        return priced ? Math.round(cell.revenue / cell.pricedRoomNights) : null
      case 'revpar':
        return priced && capacity != null && capacity > 0 ? Math.round(cell.revenue / capacity) : null
      case 'revenue':
        return priced ? Math.round(cell.revenue) : null
      case 'bookings':
        return cell.reservations.size
    }
  }

  const displayKey = (axis: Axis, key: string) => (axis === 'roomType' ? (roomTypeLabels.get(key) ?? key) : key)
  const axis1Keys = order(q.axis1, keys1)
  const axis2 = q.axis2
  const axis2Keys = axis2 ? order(axis2, keys2) : []
  const axis1Values = axis1Keys.map((k) => displayKey(q.axis1, k))
  const axis2Values = axis2 ? axis2Keys.map((k) => displayKey(axis2, k)) : []
  const result: Array<{ axis1: string; axis2: string | null; value: number | null }> = []
  for (const k1 of axis1Keys) {
    for (const k2 of axis2 ? axis2Keys : ['']) {
      result.push({
        axis1: displayKey(q.axis1, k1),
        axis2: axis2 ? displayKey(axis2, k2) : null,
        value: valueOf(q.metric, cells.get(`${k1}\u0000${k2}`), capacityFor(k1, k2)),
      })
    }
  }
  return { axis1Values, axis2Values, rows: result, reservations: new Set(nights.map((n) => n.r)).size }
}

/**
 * 部屋タイプごとの販売可能室数（タイプ別の内訳が無いための按分）。対象は今も有効なタイプだけ
 * （退役したタイプの在籍時の室数は分からないので、稼働率・REV-Perは出さない）。
 * 実績がタイプ別の停止込みで説明できるときは、停止を除いた室数の比で配る。説明できないほど多い実績は、
 * 停止が取り込み後に登録されたか客室数が変わった可能性があるため、実績を正として現在の室数比で配る
 * （過去の分母を現在の室数で切り詰めない）。
 */
export function allocateRoomTypeCapacity(input: {
  totalRooms: number
  roomTypes: Array<{ id: string; count: number }>
  roomTypeId: string
  closures: ClosureSpan[]
  date: Date
  actualAvailableRooms?: number | null
}): number | null {
  const { totalRooms, roomTypes, roomTypeId, closures, date, actualAvailableRooms } = input
  const roomType = roomTypes.find((t) => t.id === roomTypeId)
  if (!roomType) return null
  // ここで按分の土台にしたいのはタイプ別停止だけ。closedRoomsOn が全体停止を含めても
  // 二重に数えないよう先に絞る（全体停止は後で share に掛けて配る）
  const typeSpecificClosures = closures.filter((c) => c.roomTypeId != null)
  const typeClosed = closedRoomsOn(typeSpecificClosures, date, roomType.id)
  const typeBase = Math.max(0, roomType.count - typeClosed)
  const totalTypeClosed = roomTypes.reduce((sum, t) => sum + closedRoomsOn(typeSpecificClosures, date, t.id), 0)
  const allocationBase = Math.max(0, totalRooms - totalTypeClosed)
  if (actualAvailableRooms != null) {
    if (totalTypeClosed > 0 && allocationBase > 0 && actualAvailableRooms <= allocationBase) {
      return actualAvailableRooms * (typeBase / allocationBase)
    }
    return totalRooms > 0 ? actualAvailableRooms * (roomType.count / totalRooms) : 0
  }
  const share = allocationBase > 0 ? typeBase / allocationBase : 0
  const hotelWideClosed = closedRoomsOn(closures.filter((c) => c.roomTypeId == null), date)
  return Math.max(0, typeBase - hotelWideClosed * share)
}

/** 部屋タイプごとの販売可能室数を読む */
async function loadRoomTypeCapacityOf(hotelId: string, totalRooms: number, start: Date, end: Date): Promise<RoomTypeCapacityOf> {
  const lastDay = new Date(end.getTime() - DAY_MS)
  const [roomTypes, closures, actuals] = await Promise.all([
    prisma.roomType.findMany({ where: { hotelId, isActive: true }, select: { id: true, code: true, count: true } }),
    loadRoomClosures(hotelId, start, lastDay),
    prisma.dailyData.findMany({
      where: { hotelId, date: { gte: start, lte: lastDay }, availableRooms: { not: null } },
      select: { date: true, availableRooms: true },
    }),
  ])
  const roomTypeByCode = new Map(roomTypes.map((t) => [t.code.trim().toUpperCase(), t]))
  const actualByDate = new Map(actuals.map((a) => [a.date.getTime(), a.availableRooms as number]))
  const activeIds = new Set(roomTypes.map((t) => t.id))
  const retiredTypeClosures = closures.filter((c) => c.roomTypeId != null && !activeIds.has(c.roomTypeId))
  return (code, date) => {
    const roomType = roomTypeByCode.get(code)
    if (!roomType) return null
    // 退役したタイプの停止が実績に入っているかは、ホテル全体の販売可能室数だけでは分からない。
    // 他のタイプにその分を波及させるより、分母不明として出さない
    if (closedRoomsOn(retiredTypeClosures, date) > 0) return null
    return allocateRoomTypeCapacity({
      totalRooms,
      roomTypes,
      roomTypeId: roomType.id,
      closures,
      date,
      actualAvailableRooms: actualByDate.get(date.getTime()),
    })
  }
}

/** GET /analysis/free */
export async function getFreeAnalysisService(q: FreeAnalysisQuery) {
  const hotel = await loadReservationHotel(q.hotelId)
  const { start, end } = monthRange(q.year, q.month)
  const sellableOf = await loadSellableRooms(q.hotelId, hotel.totalRooms, start, new Date(end.getTime() - DAY_MS))
  const roomTypeCapacityOf = q.axis1 === 'roomType' || q.axis2 === 'roomType' ? await loadRoomTypeCapacityOf(q.hotelId, hotel.totalRooms, start, end) : undefined
  const rows = await prisma.reservation.findMany({
    where: { hotelId: q.hotelId, ...soldReservationWhere(hotel.compCountsAsSold), checkInDate: { gte: new Date(start.getTime() - 60 * DAY_MS), lt: end } },
    select: {
      bookedDate: true,
      checkInDate: true,
      nights: true,
      rooms: true,
      guests: true,
      revenue: true,
      cancelledDate: true,
      channel: true,
      roomTypeCode: true,
      segment: true,
      roomType: { select: { name: true, code: true } },
    },
  })
  return { year: q.year, month: q.month, axis1: q.axis1, axis2: q.axis2 ?? null, metric: q.metric, ...aggregateFree(rows, q, start, end, sellableOf, roomTypeCapacityOf) }
}
