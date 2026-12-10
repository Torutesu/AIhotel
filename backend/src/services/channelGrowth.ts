import { prisma } from '../lib/prisma.js'
import { addUtcDays, todayJst } from '../lib/date.js'
import { loadReservationHotel, soldReservationWhere } from './reservationScope.js'

// 伸び率の高いサイト上位3件（ダッシュボード — 表示設定で出す）。予約明細から、直近 N 日に入った予約の室泊数を
// その前の N 日と比べて、販売チャネル（サイト）ごとの伸び率を出す。
//   - 予約日（bookedDate）で数える。今日の時点で取り消されている予約は数えない（純増を見る）
//   - 室泊数 = 室数 × 泊数。売上は室料（予約明細の revenue）の合計
//   - 少なすぎるチャネルは伸び率がぶれるので、直近の室泊数が CHANNEL_GROWTH_MIN_ROOM_NIGHTS 未満は順位に入れない
//   - 前の期間が 0 のチャネルは伸び率を出さず「新規」とし、伸び率のあるチャネルの後ろに並べる
//   - チャネル名は販売チャネルのマスタ（設定タブ）の名前。マスタに無い値はそのまま、空は「不明」

export const CHANNEL_GROWTH_MIN_ROOM_NIGHTS = 3
export const CHANNEL_GROWTH_TOP = 3
export const UNKNOWN_CHANNEL = '不明'

export interface ChannelGrowthRow {
  channel: string
  name: string
  roomNights: number
  previousRoomNights: number
  revenue: number
  /** (直近 − 前) ÷ 前。前が 0 なら null（新規） */
  growthRate: number | null
}

export interface ChannelGrowth {
  /** 直近の期間（両端を含む） */
  current: { from: string; to: string }
  previous: { from: string; to: string }
  days: number
  top: ChannelGrowthRow[]
  /** 全チャネル（直近の室泊数の多い順）。画面の「すべて見る」用 */
  channels: ChannelGrowthRow[]
  totals: { roomNights: number; previousRoomNights: number }
  /** 予約明細がまったく無い（取り込み前） */
  hasReservations: boolean
}

export interface GrowthReservation {
  bookedDate: Date
  rooms: number
  nights: number
  revenue: number | null
  channel: string | null
}

const iso = (d: Date) => d.toISOString().slice(0, 10)

/** 純粋関数: 予約を直近と前の期間に分けてチャネルごとに数え、伸び率で並べる */
export function rankChannelGrowth(
  rows: GrowthReservation[],
  today: Date,
  days: number,
  names: Map<string, string> = new Map()
): Omit<ChannelGrowth, 'hasReservations'> {
  const curFrom = addUtcDays(today, -(days - 1))
  const prevFrom = addUtcDays(today, -(2 * days - 1))
  const prevTo = addUtcDays(today, -days)
  const map = new Map<string, ChannelGrowthRow>()
  for (const r of rows) {
    const t = r.bookedDate.getTime()
    const isCurrent = t >= curFrom.getTime() && t <= today.getTime()
    const isPrevious = t >= prevFrom.getTime() && t <= prevTo.getTime()
    if (!isCurrent && !isPrevious) continue
    const channel = r.channel?.trim() || UNKNOWN_CHANNEL
    const row = map.get(channel) ?? { channel, name: names.get(channel) ?? channel, roomNights: 0, previousRoomNights: 0, revenue: 0, growthRate: null }
    const roomNights = r.rooms * r.nights
    if (isCurrent) {
      row.roomNights += roomNights
      row.revenue += r.revenue ?? 0
    } else {
      row.previousRoomNights += roomNights
    }
    map.set(channel, row)
  }
  const channels = [...map.values()].map((row) => ({
    ...row,
    revenue: Math.round(row.revenue),
    growthRate: row.previousRoomNights > 0 ? Math.round(((row.roomNights - row.previousRoomNights) / row.previousRoomNights) * 1000) / 1000 : null,
  }))
  channels.sort((a, b) => b.roomNights - a.roomNights || a.name.localeCompare(b.name, 'ja'))
  const top = channels
    .filter((c) => c.roomNights >= CHANNEL_GROWTH_MIN_ROOM_NIGHTS)
    .sort((a, b) => {
      if (a.growthRate == null && b.growthRate == null) return b.roomNights - a.roomNights
      if (a.growthRate == null) return 1
      if (b.growthRate == null) return -1
      return b.growthRate - a.growthRate || b.roomNights - a.roomNights
    })
    .slice(0, CHANNEL_GROWTH_TOP)
  return {
    current: { from: iso(curFrom), to: iso(today) },
    previous: { from: iso(prevFrom), to: iso(prevTo) },
    days,
    top,
    channels,
    totals: {
      roomNights: channels.reduce((s, c) => s + c.roomNights, 0),
      previousRoomNights: channels.reduce((s, c) => s + c.previousRoomNights, 0),
    },
  }
}

/** GET /dashboard/channel-growth */
export async function getChannelGrowthService(hotelId: string, days: number, today: Date = todayJst()): Promise<ChannelGrowth> {
  const hotel = await loadReservationHotel(hotelId)
  const since = addUtcDays(today, -(2 * days - 1))
  const [rows, masters, anyReservation] = await Promise.all([
    prisma.reservation.findMany({
      where: { hotelId, bookedDate: { gte: since, lte: today }, cancelledDate: null, ...soldReservationWhere(hotel.compCountsAsSold) },
      select: { bookedDate: true, rooms: true, nights: true, revenue: true, channel: true },
    }),
    prisma.salesChannel.findMany({ where: { hotelId }, select: { code: true, name: true } }),
    prisma.reservation.findFirst({ where: { hotelId }, select: { id: true } }),
  ])
  const names = new Map(masters.map((m) => [m.code, m.name]))
  return { ...rankChannelGrowth(rows, today, days, names), hasReservations: Boolean(anyReservation) }
}
