import { prisma } from '../lib/prisma.js'
import { monthRange, todayJst } from '../lib/date.js'
import { loadReservationHotel, soldReservationWhere } from './reservationScope.js'
import { loadSellableRooms, sellableRoomNights } from './capacity.js'

// 予約明細の集計（D-13 — 分析タブの「予約動向（リードタイム・キャンセル）」と「利用人数別」を実データにする）。
// 対象月の泊（ルームナイト）を、予約ごとに次の区分で分ける:
//   - リードタイム = チェックイン日 − 予約日（当日〜361日以上前。区分は A-07）
//   - 利用人数 = 宿泊人数 ÷ 室数（1名・2名・3名・4名以上。人数の無い予約は「人数不明」）
// 室料は1泊あたり（室料 ÷ 泊数）を対象月の泊に配る。取消日のある予約は取消として別に数える。
// 前年同月比は前年同月の明細があるときだけ（無ければ null）。純関数 aggregate* をテストで固定する。

const DAY_MS = 86_400_000

/** リードタイムの区分（ルール確認事項 A-07: 3・7・14・21・30・45・60・90・120・180・240・360日前 — はいむるぶし導入計画 P1-7） */
export const LEAD_WINDOWS: Array<{ label: string; min: number; max: number }> = [
  { label: '当日', min: 0, max: 0 },
  { label: '1-3日前', min: 1, max: 3 },
  { label: '4-7日前', min: 4, max: 7 },
  { label: '8-14日前', min: 8, max: 14 },
  { label: '15-21日前', min: 15, max: 21 },
  { label: '22-30日前', min: 22, max: 30 },
  { label: '31-45日前', min: 31, max: 45 },
  { label: '46-60日前', min: 46, max: 60 },
  { label: '61-90日前', min: 61, max: 90 },
  { label: '91-120日前', min: 91, max: 120 },
  { label: '121-180日前', min: 121, max: 180 },
  { label: '181-240日前', min: 181, max: 240 },
  { label: '241-360日前', min: 241, max: 360 },
  { label: '361日以上前', min: 361, max: Infinity },
]
export const GUEST_SEGMENTS = ['1名', '2名', '3名', '4名以上', '人数不明'] as const
/** 月の予約の積み上がりの残日数。表示ルール A-06 の区分（3/7/14/21/30/45/60/90/120/180/240/360日前）に前日と結果 */
export const SEGMENT_CURVE_LEADS = [360, 240, 180, 120, 90, 60, 45, 30, 21, 14, 7, 3, 1, 0]

export interface ReservationRecord {
  bookedDate: Date
  checkInDate: Date
  nights: number
  rooms: number
  guests: number | null
  revenue: number | null
  cancelledDate: Date | null
  /** ノーショー（予約どおり来なかった — P1-11）。無い取り込みは false 扱い */
  noShow?: boolean
}

/** 対象月の泊だけを取り出した、予約ごとの数 */
interface MonthPart {
  r: ReservationRecord
  /** 対象月の泊の日付 */
  stayDates: Date[]
  roomNights: number
  revenue: number | null
  guestNights: number | null
  lead: number
  cancelled: boolean
}

function monthParts(rows: ReservationRecord[], start: Date, end: Date): MonthPart[] {
  const parts: MonthPart[] = []
  for (const r of rows) {
    const stayDates: Date[] = []
    for (let n = 0; n < r.nights; n++) {
      const d = new Date(r.checkInDate.getTime() + n * DAY_MS)
      if (d >= start && d < end) stayDates.push(d)
    }
    if (stayDates.length === 0) continue
    parts.push({
      r,
      stayDates,
      roomNights: r.rooms * stayDates.length,
      revenue: r.revenue == null ? null : (r.revenue / r.nights) * stayDates.length,
      guestNights: r.guests == null ? null : r.guests * stayDates.length,
      lead: Math.max(0, Math.round((r.checkInDate.getTime() - r.bookedDate.getTime()) / DAY_MS)),
      cancelled: r.cancelledDate != null,
    })
  }
  return parts
}

const round1 = (v: number) => Math.round(v * 10) / 10
const sum = (v: number[]) => v.reduce((a, b) => a + b, 0)

interface Metrics {
  roomNights: number
  revenue: number | null
  /** 室料の分かる予約の室泊（ADRの分母） */
  revenueRoomNights: number
  adr: number | null
  guestUnitPrice: number | null
  dor: number | null
  avgNights: number | null
  reservations: number
}

function metrics(parts: MonthPart[]): Metrics {
  const withRevenue = parts.filter((p) => p.revenue != null)
  const withGuests = parts.filter((p) => p.guestNights != null)
  const withBoth = parts.filter((p) => p.revenue != null && p.guestNights != null)
  const revenue = withRevenue.length > 0 ? sum(withRevenue.map((p) => p.revenue as number)) : null
  const revenueRoomNights = sum(withRevenue.map((p) => p.roomNights))
  const guestNights = sum(withBoth.map((p) => p.guestNights as number))
  const guestRoomNights = sum(withGuests.map((p) => p.roomNights))
  return {
    roomNights: sum(parts.map((p) => p.roomNights)),
    revenue: revenue == null ? null : Math.round(revenue),
    revenueRoomNights,
    adr: revenue != null && revenueRoomNights > 0 ? Math.round(revenue / revenueRoomNights) : null,
    guestUnitPrice: guestNights > 0 ? Math.round(sum(withBoth.map((p) => p.revenue as number)) / guestNights) : null,
    dor: guestRoomNights > 0 ? Math.round((sum(withGuests.map((p) => p.guestNights as number)) / guestRoomNights) * 100) / 100 : null,
    avgNights: parts.length > 0 ? round1(sum(parts.map((p) => p.r.nights)) / parts.length) : null,
    reservations: parts.length,
  }
}

const yoyPct = (current: number | null, lastYear: number | null) =>
  current == null || lastYear == null || lastYear === 0 ? null : round1((current / lastYear - 1) * 100)
/** 前年同月比は同じ単位どうしで出す。両方に室料があるときだけ室料、片方でも欠ければ室泊数 */
const yoyRevenueOrRooms = (
  current: Pick<Metrics, 'revenue' | 'roomNights'>,
  lastYear: Pick<Metrics, 'revenue' | 'roomNights'>
) => {
  const useRevenue = current.revenue != null && lastYear.revenue != null
  return yoyPct(useRevenue ? current.revenue : current.roomNights, useRevenue ? lastYear.revenue : lastYear.roomNights)
}
const share = (part: number | null, total: number | null) => (part == null || !total ? null : round1((part / total) * 100))

export interface AggregateInput {
  rows: ReservationRecord[]
  lastYearRows: ReservationRecord[]
  start: Date
  end: Date
  totalRooms: number
  /** 月の販売可能室数の合計（故障・休館を除く — 表示ルール A-01）。省略時は客室数 × 日数 */
  sellableRoomNights?: number
  /** 今日（ノーショー率の「到着予定」を今日より前の到着に限る）。省略時は月の全到着 */
  today?: Date
}

/**
 * 月のキャンセル率とノーショー率（表示ルール A-08）。
 * キャンセル率 = 取り消された室泊 ÷ 予約された室泊（取消を含む）。
 * ノーショー率 = ノーショーの室数 ÷ 到着予定の室数（対象月に到着する、取り消されていない予約。今日以降の到着は数えない）。
 * 分母が0のときは null（A-10）
 */
export function cancelAndNoShowRates(rows: ReservationRecord[], start: Date, end: Date, today?: Date) {
  const parts = monthParts(rows, start, end)
  const booked = sum(parts.map((p) => p.roomNights))
  const cancelledNights = sum(parts.filter((p) => p.cancelled).map((p) => p.roomNights))
  const arrivals = rows.filter(
    (r) =>
      r.cancelledDate == null &&
      r.checkInDate.getTime() >= start.getTime() &&
      r.checkInDate.getTime() < end.getTime() &&
      (today == null || r.checkInDate.getTime() < today.getTime())
  )
  const expectedArrivalRooms = sum(arrivals.map((r) => r.rooms))
  const noShowRooms = sum(arrivals.filter((r) => r.noShow).map((r) => r.rooms))
  return {
    bookedRoomNights: booked,
    cancelledRoomNights: cancelledNights,
    cancelRate: booked > 0 ? round1((cancelledNights / booked) * 100) : null,
    expectedArrivalRooms,
    noShowRooms,
    noShowRate: expectedArrivalRooms > 0 ? round1((noShowRooms / expectedArrivalRooms) * 100) : null,
  }
}

/** 予約動向（リードタイム別の予約とキャンセル） */
export function aggregateBookingWindows({ rows, lastYearRows, start, end, totalRooms, sellableRoomNights, today }: AggregateInput) {
  const days = Math.round((end.getTime() - start.getTime()) / DAY_MS)
  const capacity = sellableRoomNights ?? totalRooms * days
  const parts = monthParts(rows, start, end)
  const lyStart = new Date(Date.UTC(start.getUTCFullYear() - 1, start.getUTCMonth(), 1))
  const lyEnd = new Date(Date.UTC(end.getUTCFullYear() - 1, end.getUTCMonth(), 1))
  const lyParts = monthParts(lastYearRows, lyStart, lyEnd)
  const active = parts.filter((p) => !p.cancelled)
  const cancelled = parts.filter((p) => p.cancelled)
  const totalRevenue = metrics(active).revenue
  const totalCancelledRooms = sum(cancelled.map((p) => p.roomNights))
  const inWindow = (list: MonthPart[], w: (typeof LEAD_WINDOWS)[number]) => list.filter((p) => p.lead >= w.min && p.lead <= w.max)

  const bookings = LEAD_WINDOWS.map((w) => {
    const a = metrics(inWindow(active, w))
    const c = metrics(inWindow(cancelled, w))
    const ly = metrics(inWindow(lyParts.filter((p) => !p.cancelled), w))
    return {
      window: w.label,
      soldRooms: a.roomNights,
      occupancy: capacity > 0 ? Math.round((a.roomNights / capacity) * 1000) / 1000 : null,
      adr: a.adr,
      guestUnitPrice: a.guestUnitPrice,
      revenue: a.revenue,
      revenueShare: share(a.revenue, totalRevenue),
      cancelRate: a.roomNights + c.roomNights > 0 ? round1((c.roomNights / (a.roomNights + c.roomNights)) * 100) : null,
      dor: a.dor,
      avgNights: a.avgNights,
      yoy: yoyRevenueOrRooms(a, ly),
    }
  })
  const cancels = LEAD_WINDOWS.map((w) => {
    const a = metrics(inWindow(active, w))
    const c = metrics(inWindow(cancelled, w))
    const ly = metrics(inWindow(lyParts.filter((p) => p.cancelled), w))
    return {
      window: w.label,
      rooms: c.roomNights,
      cancelRate: a.roomNights + c.roomNights > 0 ? round1((c.roomNights / (a.roomNights + c.roomNights)) * 100) : null,
      adr: c.adr,
      guestUnitPrice: c.guestUnitPrice,
      revenue: c.revenue,
      share: share(c.roomNights, totalCancelledRooms),
      dor: c.dor,
      avgNights: c.avgNights,
      yoy: yoyPct(c.roomNights, lyParts.length > 0 ? ly.roomNights : null),
    }
  })
  return { bookings, cancels, summary: cancelAndNoShowRates(rows, start, end, today), reservations: parts.length }
}

export function guestSegment(r: Pick<ReservationRecord, "guests" | "rooms">): (typeof GUEST_SEGMENTS)[number] {
  if (r.guests == null || r.rooms <= 0) return '人数不明'
  const perRoom = Math.round(r.guests / r.rooms)
  if (perRoom <= 1) return '1名'
  if (perRoom === 2) return '2名'
  if (perRoom === 3) return '3名'
  return '4名以上'
}

/** その残日数の時点で予約済み・未取消の、対象月の泊の室数 */
function roomsAsOfLead(parts: MonthPart[], lead: number): number {
  let total = 0
  for (const p of parts) {
    for (const d of p.stayDates) {
      const asOf = d.getTime() - lead * DAY_MS
      if (p.r.bookedDate.getTime() <= asOf && (p.r.cancelledDate == null || p.r.cancelledDate.getTime() > asOf)) total += p.r.rooms
    }
  }
  return total
}

/**
 * その残日数の時点が、月のすべての泊で今日までに来ているか。
 * 来ていない泊は「今の予約」しか分からず、数えると前年の結果より少なく（失速したように）見えるので、値を出さない
 */
const leadReached = (end: Date, lead: number, today: Date) => end.getTime() - DAY_MS - lead * DAY_MS <= today.getTime()

/** 利用人数別（需要構成の表と同じ項目）と、区分ごとの月の予約の積み上がり */
export function aggregateGuestCounts({ rows, lastYearRows, start, end, totalRooms, sellableRoomNights, today = todayJst() }: AggregateInput) {
  const days = Math.round((end.getTime() - start.getTime()) / DAY_MS)
  const capacity = sellableRoomNights ?? totalRooms * days
  const parts = monthParts(rows, start, end)
  const lyStart = new Date(Date.UTC(start.getUTCFullYear() - 1, start.getUTCMonth(), 1))
  const lyEnd = new Date(Date.UTC(end.getUTCFullYear() - 1, end.getUTCMonth(), 1))
  const lyParts = monthParts(lastYearRows, lyStart, lyEnd)
  const active = parts.filter((p) => !p.cancelled)
  const all = metrics(active)
  const segments = GUEST_SEGMENTS.map((name) => {
    const segParts = parts.filter((p) => guestSegment(p.r) === name)
    const seg = segParts.filter((p) => !p.cancelled)
    const lySeg = lyParts.filter((p) => guestSegment(p.r) === name)
    const m = metrics(seg)
    const ly = metrics(lySeg.filter((p) => !p.cancelled))
    return {
      key: name,
      name,
      soldRooms: m.roomNights,
      occupancy: capacity > 0 ? Math.round((m.roomNights / capacity) * 1000) / 1000 : null,
      adr: m.adr,
      guestUnitPrice: m.guestUnitPrice,
      revenue: m.revenue,
      revenueShare: share(m.revenue, all.revenue),
      roomsShare: share(m.roomNights, all.roomNights),
      dor: m.dor,
      avgNights: m.avgNights,
      yoy: yoyRevenueOrRooms(m, ly),
      curve: SEGMENT_CURVE_LEADS.map((lead) => ({
        lead,
        rooms: leadReached(end, lead, today) ? roomsAsOfLead(segParts, lead) : null,
        lastYear: lyParts.length > 0 ? roomsAsOfLead(lySeg, lead) : null,
      })),
    }
  }).filter((s) => s.soldRooms > 0 || s.key !== '人数不明')
  return { segments, reservations: parts.length }
}

async function loadMonth(hotelId: string, year: number, month: number) {
  const hotel = await loadReservationHotel(hotelId)
  const sold = soldReservationWhere(hotel.compCountsAsSold)
  const { start, end } = monthRange(year, month)
  const ly = monthRange(year - 1, month)
  // 泊数は最大60泊なので、60日前のチェックインまで見れば対象月にかかる予約はすべて入る
  const select = { bookedDate: true, checkInDate: true, nights: true, rooms: true, guests: true, revenue: true, cancelledDate: true, noShow: true } as const
  const [rows, lastYearRows] = await Promise.all([
    prisma.reservation.findMany({ where: { hotelId, ...sold, checkInDate: { gte: new Date(start.getTime() - 60 * DAY_MS), lt: end } }, select }),
    prisma.reservation.findMany({ where: { hotelId, ...sold, checkInDate: { gte: new Date(ly.start.getTime() - 60 * DAY_MS), lt: ly.end } }, select }),
  ])
  const sellableOf = await loadSellableRooms(hotelId, hotel.totalRooms, start, new Date(end.getTime() - DAY_MS))
  const days = Math.round((end.getTime() - start.getTime()) / DAY_MS)
  return { rows, lastYearRows, start, end, totalRooms: hotel.totalRooms, sellableRoomNights: sellableRoomNights(sellableOf, start, days), today: todayJst() }
}

// ---- 区分（チャネル・部屋タイプ）ごとの月の予約の積み上がり（分析タブの需要構成 — D-13） ----

export type SegmentAxis = 'channel' | 'roomType'
export const UNKNOWN_SEGMENT = '（不明）'

/** 区分ごとの販売室泊・売上と、月の予約の積み上がり（純関数）。keyOf が区分の値を返す */
export function aggregateSegmentCurves<R extends ReservationRecord>(
  { rows, lastYearRows, start, end, today }: { rows: R[]; lastYearRows: R[]; start: Date; end: Date; today: Date },
  keyOf: (r: R) => string
) {
  const parts = monthParts(rows, start, end)
  const lyStart = new Date(Date.UTC(start.getUTCFullYear() - 1, start.getUTCMonth(), 1))
  const lyEnd = new Date(Date.UTC(end.getUTCFullYear() - 1, end.getUTCMonth(), 1))
  const lyParts = monthParts(lastYearRows, lyStart, lyEnd)
  const keys = [...new Set(parts.map((p) => keyOf(p.r as R)))]
  const segments = keys.map((key) => {
    const mine = parts.filter((p) => keyOf(p.r as R) === key)
    const lyMine = lyParts.filter((p) => keyOf(p.r as R) === key)
    const m = metrics(mine.filter((p) => !p.cancelled))
    return {
      key,
      roomNights: m.roomNights,
      revenue: m.revenue,
      revenueRoomNights: m.revenueRoomNights,
      curve: SEGMENT_CURVE_LEADS.map((lead) => ({
        lead,
        rooms: leadReached(end, lead, today) ? roomsAsOfLead(mine, lead) : null,
        lastYear: lyParts.length > 0 ? roomsAsOfLead(lyMine, lead) : null,
      })),
    }
  })
  return { segments: segments.sort((a, b) => b.roomNights - a.roomNights), reservations: parts.length }
}

/** GET /analysis/segment-curves?by=channel|roomType */
export async function getSegmentCurvesService(hotelId: string, year: number, month: number, by: SegmentAxis) {
  const hotel = await loadReservationHotel(hotelId)
  const sold = soldReservationWhere(hotel.compCountsAsSold)
  const { start, end } = monthRange(year, month)
  const ly = monthRange(year - 1, month)
  const select = {
    bookedDate: true,
    checkInDate: true,
    nights: true,
    rooms: true,
    guests: true,
    revenue: true,
    cancelledDate: true,
    channel: true,
    roomTypeId: true,
  } as const
  const [rows, lastYearRows] = await Promise.all([
    prisma.reservation.findMany({ where: { hotelId, ...sold, checkInDate: { gte: new Date(start.getTime() - 60 * DAY_MS), lt: end } }, select }),
    prisma.reservation.findMany({ where: { hotelId, ...sold, checkInDate: { gte: new Date(ly.start.getTime() - 60 * DAY_MS), lt: ly.end } }, select }),
  ])
  const keyOf = (r: (typeof rows)[number]) => (by === 'channel' ? r.channel?.trim() : r.roomTypeId) || UNKNOWN_SEGMENT
  return { by, ...aggregateSegmentCurves({ rows, lastYearRows, start, end, today: todayJst() }, keyOf) }
}

/** GET /analysis/booking-windows */
export async function getBookingWindowsService(hotelId: string, year: number, month: number) {
  return aggregateBookingWindows(await loadMonth(hotelId, year, month))
}

/** GET /analysis/guest-counts */
export async function getGuestCountsService(hotelId: string, year: number, month: number) {
  return aggregateGuestCounts(await loadMonth(hotelId, year, month))
}

// ======================================
// 宿泊日・宿泊月のブッキングカーブの系列（分析タブのブッキングカーブグラフ — D-13）
// 稼働室数の実測（全体）は GET /daily/booking-curve（予約の推移）が出す。ここは予約明細から
// ADR・前年（364日前 = 同じ曜日）・利用人数別の内訳と、月単位の積み上がりを作る。予算は日別予算・月の予算の室数（最終の目標）
// ======================================

/** 宿泊日のカーブの残日数の範囲（0〜180日前） */
export const STAY_CURVE_MAX_DAYS = 180

type CurveRecord = Pick<ReservationRecord, 'bookedDate' | 'checkInDate' | 'nights' | 'rooms' | 'guests' | 'revenue' | 'cancelledDate'>

const covers = (r: CurveRecord, d: Date) => r.checkInDate.getTime() <= d.getTime() && d.getTime() < r.checkInDate.getTime() + r.nights * DAY_MS
/** 時点 asOf で予約済み・未取消か（取消日の前日までの時点だけに数える） */
const onBooks = (r: CurveRecord, asOf: number) => r.bookedDate.getTime() <= asOf && (r.cancelledDate == null || r.cancelledDate.getTime() > asOf)

/** 予約の ADR（1泊あたりの室料 ÷ 室数。室料のある予約だけ） */
function adrOf(list: CurveRecord[]): number | null {
  const priced = list.filter((r) => r.revenue != null)
  const rooms = sum(priced.map((r) => r.rooms))
  return rooms > 0 ? Math.round(sum(priced.map((r) => (r.revenue as number) / r.nights)) / rooms) : null
}

/** 1つの宿泊日の、残日数ごとの室数・ADR・前年の室数・利用人数別の室数と ADR（純関数）。fromDaysBefore より前（未来の時点）は作らない */
export function aggregateStayDateCurve(rows: CurveRecord[], lastYearRows: CurveRecord[], date: Date, fromDaysBefore = 0) {
  const lyDate = new Date(date.getTime() - 364 * DAY_MS)
  const stay = rows.filter((r) => covers(r, date))
  const lyStay = lastYearRows.filter((r) => covers(r, lyDate))
  const points = []
  for (let daysBefore = STAY_CURVE_MAX_DAYS; daysBefore >= Math.max(0, fromDaysBefore); daysBefore--) {
    const asOf = date.getTime() - daysBefore * DAY_MS
    const live = stay.filter((r) => onBooks(r, asOf))
    points.push({
      daysBefore,
      rooms: sum(live.map((r) => r.rooms)),
      adr: adrOf(live),
      lastYearRooms: lyStay.length > 0 ? sum(lyStay.filter((r) => onBooks(r, asOf - 364 * DAY_MS)).map((r) => r.rooms)) : null,
      segments: Object.fromEntries(
        GUEST_SEGMENTS.map((seg) => {
          const list = live.filter((r) => guestSegment(r) === seg)
          return [seg, { rooms: sum(list.map((r) => r.rooms)), adr: adrOf(list) }]
        }),
      ) as Record<(typeof GUEST_SEGMENTS)[number], { rooms: number; adr: number | null }>,
    })
  }
  return { reservations: stay.length, lastYearReservations: lyStay.length, points }
}

/** 宿泊月の積み上がり（残月数 6〜0。0 は月末時点＝最終）。今日より後の時点は null（今の予約を結果と見せない）。月単位のブッキングカーブ（純関数） */
export function aggregateStayMonthCurve(rows: CurveRecord[], lastYearRows: CurveRecord[], start: Date, end: Date, today: Date) {
  const lyStart = new Date(Date.UTC(start.getUTCFullYear() - 1, start.getUTCMonth(), 1))
  const lyEnd = new Date(Date.UTC(end.getUTCFullYear() - 1, end.getUTCMonth(), 1))
  // 残月数 k の時点 = 宿泊月の1日の (k-1) か月前の1日。k=0 は月末（翌月1日）
  const snapshot = (monthStart: Date, k: number) => (k === 0 ? new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() + 1, 1)) : new Date(Date.UTC(monthStart.getUTCFullYear(), monthStart.getUTCMonth() - (k - 1), 1)))
  const nightsIn = (list: CurveRecord[], s: Date, e: Date) => {
    const out: Array<{ r: CurveRecord; d: number }> = []
    for (const r of list) for (let n = 0; n < r.nights; n++) {
      const d = r.checkInDate.getTime() + n * DAY_MS
      if (d >= s.getTime() && d < e.getTime()) out.push({ r, d })
    }
    return out
  }
  const nights = nightsIn(rows, start, end)
  const lyNights = nightsIn(lastYearRows, lyStart, lyEnd)
  // 泊の日より後の時点では、その泊の日の時点で数える（泊のあとの予約・取消は関係ない）
  const asOf = (list: typeof nights, t: Date, filter?: (r: CurveRecord) => boolean) =>
    sum(list.filter(({ r, d }) => (!filter || filter(r)) && onBooks(r, Math.min(t.getTime(), d))).map(({ r }) => r.rooms))
  const ks = [7, 6, 5, 4, 3, 2, 1, 0]
  const cumulative = ks.map((k) => asOf(nights, snapshot(start, k)))
  const lyCumulative = ks.map((k) => asOf(lyNights, snapshot(lyStart, k)))
  const segCumulative = Object.fromEntries(
    GUEST_SEGMENTS.map((s) => [s, ks.map((k) => asOf(nights, snapshot(start, k), (r) => guestSegment(r) === s))]),
  ) as Record<(typeof GUEST_SEGMENTS)[number], number[]>
  const reached = (k: number) => snapshot(start, k) <= today
  const points = ks.slice(1).map((k, i) => ({
    monthsBefore: k,
    cumulative: reached(k) ? cumulative[i + 1] : null,
    monthly: reached(k) ? cumulative[i + 1] - cumulative[i] : null,
    lastYearCumulative: lyNights.length > 0 ? lyCumulative[i + 1] : null,
    segments: Object.fromEntries(GUEST_SEGMENTS.map((s) => [s, reached(k) ? segCumulative[s][i + 1] : null])) as Record<(typeof GUEST_SEGMENTS)[number], number | null>,
  }))
  return { reservations: new Set(nights.map(({ r }) => r)).size, points }
}

const CURVE_SELECT = { bookedDate: true, checkInDate: true, nights: true, rooms: true, guests: true, revenue: true, cancelledDate: true } as const

type SegmentedCurveRecord = CurveRecord & { segment: 'INDIVIDUAL' | 'GROUP'; roomTypeId: string | null }

/** 1つの宿泊日の、残日数ごとの団体の室数と部屋タイプ別の室数・ADR（純関数）。団体が無ければ groupRooms は null */
export function aggregateStayDateBreakdowns(
  rows: SegmentedCurveRecord[],
  date: Date,
  fromDaysBefore: number,
  roomTypes: Array<{ id: string; name: string }>
) {
  const stay = rows.filter((r) => covers(r, date))
  const leads: number[] = []
  for (let d = STAY_CURVE_MAX_DAYS; d >= Math.max(0, fromDaysBefore); d--) leads.push(d)
  const liveAt = (daysBefore: number) => stay.filter((r) => onBooks(r, date.getTime() - daysBefore * DAY_MS))
  const groups = stay.filter((r) => r.segment === 'GROUP')
  const groupRooms =
    groups.length > 0 ? leads.map((daysBefore) => ({ daysBefore, rooms: sum(liveAt(daysBefore).filter((r) => r.segment === 'GROUP').map((r) => r.rooms)) })) : null
  const roomType = roomTypes
    .filter((t) => stay.some((r) => r.roomTypeId === t.id))
    .map((t) => ({
      label: t.name,
      points: leads.map((daysBefore) => {
        const list = liveAt(daysBefore).filter((r) => r.roomTypeId === t.id)
        return { daysBefore, roomsBooked: sum(list.map((r) => r.rooms)), adr: adrOf(list) }
      }),
    }))
  return { groupRooms, roomType }
}

/** 宿泊日の予約明細から、ブッキングカーブの ADR の推移と利用人数別の内訳を作る（GET /daily/booking-curve が使う）。明細が無ければ null */
export async function loadStayDateSeries(hotelId: string, date: Date, today: Date) {
  const around = { gte: new Date(date.getTime() - 60 * DAY_MS), lte: date }
  const hotel = await loadReservationHotel(hotelId)
  const [rows, roomTypes] = await Promise.all([
    prisma.reservation.findMany({
      where: { hotelId, ...soldReservationWhere(hotel.compCountsAsSold), checkInDate: around },
      select: { ...CURVE_SELECT, segment: true, individualConfirmed: true, roomTypeId: true, noShow: true },
    }),
    prisma.roomType.findMany({ where: { hotelId }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }], select: { id: true, name: true } }),
  ])
  const fromDaysBefore = Math.max(0, Math.round((date.getTime() - today.getTime()) / DAY_MS))
  const curve = aggregateStayDateCurve(rows, [], date, fromDaysBefore)
  if (curve.reservations === 0) return null
  const breakdowns = aggregateStayDateBreakdowns(rows, date, fromDaysBefore, roomTypes)
  return {
    groupRooms: breakdowns.groupRooms,
    roomType: breakdowns.roomType,
    adrHistory: curve.points.map(({ daysBefore, adr }) => {
      const asOf = date.getTime() - daysBefore * DAY_MS
      const live = rows.filter((r) => covers(r, date) && onBooks(r, asOf) && !(daysBefore === 0 && r.noShow))
      return {
        daysBefore, adr: daysBefore === 0 ? adrOf(live) : adr,
        individualAdr: adrOf(live.filter((r) => r.segment === 'INDIVIDUAL' && r.individualConfirmed)),
        groupAdr: adrOf(live.filter((r) => r.segment === 'GROUP')),
      }
    }),
    guests: GUEST_SEGMENTS.filter((seg) => curve.points.some((p) => p.segments[seg].rooms > 0)).map((seg) => ({
      label: seg === '人数不明' ? seg : `${seg}利用`,
      points: curve.points.map((p) => ({ daysBefore: p.daysBefore, roomsBooked: p.segments[seg].rooms, adr: p.segments[seg].adr })),
    })),
  }
}

/** GET /analysis/month-curve?year=&month= — 月単位のブッキングカーブ */
export async function getStayMonthCurveService(hotelId: string, year: number, month: number) {
  const hotel = await loadReservationHotel(hotelId)
  const sold = soldReservationWhere(hotel.compCountsAsSold)
  const { start, end } = monthRange(year, month)
  const ly = monthRange(year - 1, month)
  const [rows, lastYearRows, budget] = await Promise.all([
    prisma.reservation.findMany({ where: { hotelId, ...sold, checkInDate: { gte: new Date(start.getTime() - 60 * DAY_MS), lt: end } }, select: CURVE_SELECT }),
    prisma.reservation.findMany({ where: { hotelId, ...sold, checkInDate: { gte: new Date(ly.start.getTime() - 60 * DAY_MS), lt: ly.end } }, select: CURVE_SELECT }),
    prisma.monthlyBudget.findFirst({ where: { hotelId, year, month }, select: { budgetRooms: true } }),
  ])
  return { year, month, totalRooms: hotel.totalRooms, budgetRooms: budget?.budgetRooms ?? null, segmentNames: [...GUEST_SEGMENTS], ...aggregateStayMonthCurve(rows, lastYearRows, start, end, todayJst()) }
}
