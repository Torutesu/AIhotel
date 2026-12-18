// 在庫表（F-DASH-08 — 2026-10 a02・DB02）の計算（純関数）。
// 選んだ日から14日を列に、部屋タイプ別の残室と比較時点からの増減、故障部屋、個人・団体の予約室数、
// 団体の wash（取消見込み）と想定室数、残室想定（残室 ＋ wash 想定）を出す。
//
// 残室は予約明細（Reservation）から作る。予約日・取消日があるので、比較時点（前日・1週間前・1か月前）の残室も後から作れる
// （PMS では過去の時点の残室を見られないため、本システムで作る）。部屋は物理的に埋まるので、ハウスユース・COMP も数える。
// 故障部屋は販売停止（RoomClosure）。比較時点でも今の登録を使う。

const DAY_MS = 86_400_000

export interface InventoryReservation {
  bookedDate: Date
  checkInDate: Date
  nights: number
  rooms: number
  cancelledDate: Date | null
  roomTypeId: string | null
  segment: 'INDIVIDUAL' | 'GROUP'
  individualConfirmed?: boolean
  groupType: string | null
  groupCode: string | null
  noShow?: boolean
}

export interface InventoryRoomType {
  id: string
  name: string
  code: string
  count: number
}

export interface InventoryClosure {
  startDate: Date
  endDate: Date
  rooms: number
  roomTypeId: string | null
}

export interface GroupFigures {
  booked: number
  wash: number
  expected: number
}

export interface InventoryDay {
  date: string
  dow: number
  types: Array<{ id: string; remaining: number; diff: number; outOfOrder: number }>
  /** 部屋タイプの無い予約の室数（タイプ別の残室には入らない。合計には入る） */
  unassignedBooked: number
  totalRemaining: number
  totalDiff: number
  totalOutOfOrder: number
  individualBooked: number
  unknownBooked: number
  group: GroupFigures
  segments: Record<string, GroupFigures>
  /** 残室想定 = 残室 ＋ wash 想定（団体の取消見込みは売り直せる） */
  sellable: number
}

const covers = (r: InventoryReservation, t: number) => r.checkInDate.getTime() <= t && t < r.checkInDate.getTime() + r.nights * DAY_MS
/** 時点 asOf（その日の終わり）で予約済み・未取消か */
const onBooks = (r: InventoryReservation, asOf: number) =>
  r.bookedDate.getTime() <= asOf && (r.cancelledDate == null || r.cancelledDate.getTime() > asOf)
const inClosure = (c: InventoryClosure, t: number) => c.startDate.getTime() <= t && t <= c.endDate.getTime()

export const UNSPECIFIED_GROUP_TYPE = '種別なし'

/**
 * 団体の種別ごとの wash 率（過去の実績 — 純関数）。
 * 到着30日前の時点で予約済みだった団体の室数のうち、そのあと取り消された・ノーショーになった室数の割合。
 * 過去1年に到着した団体の予約で数え、30日前の時点の室数が minRooms に満たない種別は出さない（少なすぎて当てにならない）
 */
export function historicalGroupWashRates(rows: InventoryReservation[], today: Date, minRooms = 20): Map<string, number> {
  const from = today.getTime() - 365 * DAY_MS
  const totals = new Map<string, { base: number; washed: number }>()
  for (const r of rows) {
    if (r.segment !== 'GROUP') continue
    const arrival = r.checkInDate.getTime()
    if (arrival < from || arrival >= today.getTime()) continue
    const asOf = arrival - 30 * DAY_MS
    if (!onBooks(r, asOf)) continue
    const key = r.groupType ?? UNSPECIFIED_GROUP_TYPE
    const t = totals.get(key) ?? { base: 0, washed: 0 }
    t.base += r.rooms
    if (r.cancelledDate != null || r.noShow) t.washed += r.rooms
    totals.set(key, t)
  }
  const rates = new Map<string, number>()
  for (const [key, t] of totals) if (t.base >= minRooms) rates.set(key, Math.round((t.washed / t.base) * 1000) / 1000)
  return rates
}

export interface BuildInventoryInput {
  start: Date
  days: number
  /** 今日（JST の日付）。この日の終わりの時点を「今」とする */
  today: Date
  /** 比較時点 = 今日 − compareDays */
  compareDays: number
  totalRooms: number
  roomTypes: InventoryRoomType[]
  closures: InventoryClosure[]
  reservations: InventoryReservation[]
  /** 団体の予約の wash 率（0〜1） */
  washRateOf: (r: InventoryReservation) => number
}

/**
 * 日ごとの在庫（残室・故障・団体の wash）。部屋を押さえている予約はすべて数える:
 * ハウスユース・COMP（部屋は使う）、ノーショー（部屋は押さえて売った — 予約の推移の countsAsSold と同じ）
 */
export function buildInventory(input: BuildInventoryInput): InventoryDay[] {
  const { start, days, today, compareDays, totalRooms, roomTypes, closures, reservations, washRateOf } = input
  const now = today.getTime()
  const prev = now - compareDays * DAY_MS
  const result: InventoryDay[] = []
  for (let i = 0; i < days; i++) {
    const t = start.getTime() + i * DAY_MS
    const stay = reservations.filter((r) => covers(r, t))
    const live = stay.filter((r) => onBooks(r, now))
    const earlier = stay.filter((r) => onBooks(r, prev))
    const dayClosures = closures.filter((c) => inClosure(c, t))
    const sumRooms = (list: InventoryReservation[]) => list.reduce((a, r) => a + r.rooms, 0)

    const types = roomTypes.map((type) => {
      const outOfOrder = dayClosures.filter((c) => c.roomTypeId === type.id).reduce((a, c) => a + c.rooms, 0)
      const remaining = type.count - outOfOrder - sumRooms(live.filter((r) => r.roomTypeId === type.id))
      const before = type.count - outOfOrder - sumRooms(earlier.filter((r) => r.roomTypeId === type.id))
      return { id: type.id, remaining, diff: remaining - before, outOfOrder }
    })
    const totalOutOfOrder = dayClosures.reduce((a, c) => a + c.rooms, 0)
    const totalRemaining = totalRooms - totalOutOfOrder - sumRooms(live)
    const totalBefore = totalRooms - totalOutOfOrder - sumRooms(earlier)

    const segments: Record<string, GroupFigures> = {}
    let washTotal = 0
    for (const r of live.filter((x) => x.segment === 'GROUP')) {
      const key = r.groupType ?? UNSPECIFIED_GROUP_TYPE
      const seg = segments[key] ?? { booked: 0, wash: 0, expected: 0 }
      const wash = r.rooms * Math.min(1, Math.max(0, washRateOf(r)))
      seg.booked += r.rooms
      seg.wash += wash
      washTotal += wash
      segments[key] = seg
    }
    for (const seg of Object.values(segments)) {
      seg.wash = Math.round(seg.wash)
      seg.expected = seg.booked - seg.wash
    }
    const groupBooked = Object.values(segments).reduce((a, s) => a + s.booked, 0)
    const groupWash = Math.round(washTotal)
    const date = new Date(t)
    result.push({
      date: date.toISOString().slice(0, 10),
      dow: date.getUTCDay(),
      types,
      unassignedBooked: sumRooms(live.filter((r) => r.roomTypeId == null || !roomTypes.some((x) => x.id === r.roomTypeId))),
      totalRemaining,
      totalDiff: totalRemaining - totalBefore,
      totalOutOfOrder,
      individualBooked: sumRooms(live.filter((r) => r.segment === 'INDIVIDUAL' && r.individualConfirmed !== false)),
      unknownBooked: sumRooms(live.filter((r) => r.segment === 'INDIVIDUAL' && r.individualConfirmed === false)),
      group: { booked: groupBooked, wash: groupWash, expected: groupBooked - groupWash },
      segments,
      sellable: totalRemaining + groupWash,
    })
  }
  return result
}
