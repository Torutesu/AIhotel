import { prisma } from '../lib/prisma.js'
import { loadReservationHotel, soldReservationWhere } from './reservationScope.js'

// セグメント別クロス分析（分析タブ）。予約明細を、期間の泊でチャネル・地域・個人/団体・部屋タイプ・タイプグループ・マーケット・ソースに分けて
// 室泊・人泊・ADR・予約件数を出す。個人だけ・団体だけ・全体を選べ、チャネルには部屋タイプを掛け合わせられる。
// キャンセル分析は取り消された予約だけを数える。

const DAY_MS = 86_400_000

export const CROSS_KEYS = ['channel', 'region', 'segment', 'roomType', 'typeGroup', 'market', 'source'] as const
export type CrossKey = (typeof CROSS_KEYS)[number]
export type CrossScope = 'individual' | 'group' | 'total'

export interface CrossReservation {
  checkInDate: Date
  nights: number
  rooms: number
  guests: number | null
  revenue: number | null
  cancelledDate: Date | null
  channel: string | null
  region: string | null
  market: string | null
  source: string | null
  segment: 'INDIVIDUAL' | 'GROUP'
  individualConfirmed?: boolean
  groupType: string | null
  roomTypeId: string | null
}

export interface CrossRoomType {
  id: string
  name: string
  capacity: number
}

export interface CrossRow {
  key: string
  /** 部屋タイプを掛け合わせたときの部屋タイプ名 */
  roomType: string | null
  roomNights: number
  guestNights: number | null
  revenue: number | null
  adr: number | null
  reservations: number
  /** 室泊の構成比（%） */
  share: number
}

export const UNKNOWN = '（未設定）'

/** 定員からタイプグループ（予約タイプをまとめる単位） */
export function typeGroupOf(capacity: number | undefined): string {
  if (capacity == null) return UNKNOWN
  if (capacity <= 1) return 'シングル'
  if (capacity === 2) return 'ダブル・ツイン'
  if (capacity === 3) return 'トリプル'
  return '4名以上'
}

export function crossKeyOf(r: CrossReservation, key: CrossKey, roomTypes: Map<string, CrossRoomType>): string {
  const clean = (v: string | null) => v?.trim() || UNKNOWN
  switch (key) {
    case 'channel':
      return clean(r.channel)
    case 'region':
      return clean(r.region)
    case 'market':
      return clean(r.market)
    case 'source':
      return clean(r.source)
    case 'segment':
      return r.segment === 'GROUP' ? `団体${r.groupType ? `（${r.groupType}）` : ''}` : r.individualConfirmed === false ? '区分未確認' : '個人'
    case 'roomType':
      return (r.roomTypeId && roomTypes.get(r.roomTypeId)?.name) || UNKNOWN
    case 'typeGroup':
      return typeGroupOf(r.roomTypeId ? roomTypes.get(r.roomTypeId)?.capacity : undefined)
  }
}

/** 期間（from〜to の泊、両端を含む）でまとめる（純関数）。daily は泊の日ごとの区分別の室数（グラフの日別の積み上げ） */
export function aggregateCross(
  rows: CrossReservation[],
  opts: { from: Date; to: Date; key: CrossKey; scope: CrossScope; cancelled: boolean; includeRoomType: boolean; roomTypes: CrossRoomType[] }
) {
  const types = new Map(opts.roomTypes.map((t) => [t.id, t]))
  const acc = new Map<string, { key: string; roomType: string | null; roomNights: number; guestNights: number; guestKnown: boolean; revenue: number; revenueRooms: number; reservations: Set<number> }>()
  const daily = new Map<string, Map<string, number>>()
  rows.forEach((r, index) => {
    if (opts.cancelled ? r.cancelledDate == null : r.cancelledDate != null) return
    if (opts.scope === 'individual' && (r.segment === 'GROUP' || r.individualConfirmed === false)) return
    if (opts.scope === 'group' && r.segment !== 'GROUP') return
    const key = crossKeyOf(r, opts.key, types)
    const roomType = opts.includeRoomType ? (r.roomTypeId && types.get(r.roomTypeId)?.name) || UNKNOWN : null
    const id = `${key}\u0000${roomType ?? ''}`
    for (let n = 0; n < r.nights; n++) {
      const t = r.checkInDate.getTime() + n * DAY_MS
      if (t < opts.from.getTime() || t > opts.to.getTime()) continue
      const a = acc.get(id) ?? { key, roomType, roomNights: 0, guestNights: 0, guestKnown: true, revenue: 0, revenueRooms: 0, reservations: new Set<number>() }
      a.roomNights += r.rooms
      if (r.guests == null) a.guestKnown = false
      else a.guestNights += r.guests
      if (r.revenue != null) {
        a.revenue += r.revenue / r.nights
        a.revenueRooms += r.rooms
      }
      a.reservations.add(index)
      acc.set(id, a)
      const date = new Date(t).toISOString().slice(0, 10)
      const day = daily.get(date) ?? new Map<string, number>()
      day.set(key, (day.get(key) ?? 0) + r.rooms)
      daily.set(date, day)
    }
  })
  const total = [...acc.values()].reduce((s, a) => s + a.roomNights, 0)
  const result: CrossRow[] = [...acc.values()]
    .map((a) => ({
      key: a.key,
      roomType: a.roomType,
      roomNights: a.roomNights,
      guestNights: a.guestKnown ? a.guestNights : null,
      revenue: a.revenueRooms > 0 ? Math.round(a.revenue) : null,
      adr: a.revenueRooms > 0 ? Math.round(a.revenue / a.revenueRooms) : null,
      reservations: a.reservations.size,
      share: total > 0 ? Math.round((a.roomNights / total) * 1000) / 10 : 0,
    }))
    .sort((x, y) => y.roomNights - x.roomNights || x.key.localeCompare(y.key, 'ja'))
  const days: Array<{ date: string; values: Record<string, number> }> = []
  for (let t = opts.from.getTime(); t <= opts.to.getTime(); t += DAY_MS) {
    const date = new Date(t).toISOString().slice(0, 10)
    days.push({ date, values: Object.fromEntries(daily.get(date) ?? []) })
  }
  return { rows: result, daily: days, totalRoomNights: total }
}

export async function getSegmentCrossService(q: {
  hotelId: string
  from: string
  to: string
  key: CrossKey
  scope: CrossScope
  cancelled: boolean
  includeRoomType: boolean
}) {
  const hotel = await loadReservationHotel(q.hotelId)
  const from = new Date(`${q.from}T00:00:00Z`)
  const to = new Date(`${q.to}T00:00:00Z`)
  const [rows, roomTypes] = await Promise.all([
    prisma.reservation.findMany({
      where: { hotelId: q.hotelId, ...soldReservationWhere(hotel.compCountsAsSold), checkInDate: { gte: new Date(from.getTime() - 60 * DAY_MS), lte: to } },
      select: {
        checkInDate: true,
        nights: true,
        rooms: true,
        guests: true,
        revenue: true,
        cancelledDate: true,
        channel: true,
        region: true,
        market: true,
        source: true,
        segment: true,
        individualConfirmed: true,
        groupType: true,
        roomTypeId: true,
      },
    }),
    prisma.roomType.findMany({ where: { hotelId: q.hotelId }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }], select: { id: true, name: true, capacity: true } }),
  ])
  return { ...q, reservations: rows.length, ...aggregateCross(rows, { ...q, from, to, roomTypes }) }
}
