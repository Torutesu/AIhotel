import type { Prisma } from '@prisma/client'
import { roundRate, kpiRatio } from '@hotel-revenue-system/shared/pricing'
import { prisma } from '../lib/prisma.js'

// 販売可能室数（はいむるぶし導入計画 P1-3、ヒアリング ID1・2、A-01・A-03）。
// 販売可能室数 = 客室数 − その日に販売を止めている室数（故障・改装・休館）。稼働率と RevPAR はこれで割る。
// 結果の出た日は日次実績の availableRooms（取り込んだ時点の値）を、無ければ販売停止の登録（RoomClosure）から決める。

const DAY_MS = 86_400_000

export interface ClosureSpan {
  startDate: Date
  endDate: Date
  rooms: number
  roomTypeId?: string | null
}

/** その日に止めている室数（範囲が重なる登録の合計。部屋タイプを指定したら、そのタイプとホテル全体の登録） */
export function closedRoomsOn(closures: ClosureSpan[], date: Date, roomTypeId?: string): number {
  const t = date.getTime()
  return closures
    .filter((c) => c.startDate.getTime() <= t && t <= c.endDate.getTime())
    .filter((c) => roomTypeId === undefined || c.roomTypeId === roomTypeId || c.roomTypeId == null)
    .reduce((sum, c) => sum + c.rooms, 0)
}

/** 販売可能室数（0 未満にはしない） */
export function sellableRooms(totalRooms: number, closures: ClosureSpan[], date: Date): number {
  return Math.max(0, totalRooms - closedRoomsOn(closures, date))
}

/**
 * 部屋タイプ別の販売可能室数。ホテル全体の販売停止はどのタイプの部屋か決められないので、
 * タイプ別の分母には入れない（在庫表のタイプ別の故障部屋と同じ扱い）
 */
export function sellableRoomTypeRooms(typeRoomCount: number, closures: ClosureSpan[], date: Date, roomTypeId: string): number {
  const t = date.getTime()
  const closed = closures
    .filter((c) => c.roomTypeId === roomTypeId && c.startDate.getTime() <= t && t <= c.endDate.getTime())
    .reduce((sum, c) => sum + c.rooms, 0)
  return Math.max(0, typeRoomCount - closed)
}

type CapacityDb = Prisma.TransactionClient | typeof prisma

export async function loadRoomClosures(hotelId: string, from: Date, to: Date, db: CapacityDb = prisma): Promise<ClosureSpan[]> {
  return db.roomClosure.findMany({
    where: { hotelId, startDate: { lte: to }, endDate: { gte: from } },
    select: { startDate: true, endDate: true, rooms: true, roomTypeId: true },
  })
}

/**
 * 日付ごとの販売可能室数を引ける関数。from〜to（両端を含む）の外は客室数
 */
export async function loadSellableRooms(
  hotelId: string,
  totalRooms: number,
  from: Date,
  to: Date,
  db: CapacityDb = prisma
): Promise<(date: Date) => number> {
  const [closures, actuals] = await Promise.all([
    loadRoomClosures(hotelId, from, to, db),
    db.dailyData.findMany({
      where: { hotelId, date: { gte: from, lte: to }, availableRooms: { not: null } },
      select: { date: true, availableRooms: true },
    }),
  ])
  const actualByDate = new Map(actuals.map((a) => [a.date.getTime(), a.availableRooms as number]))
  return (date: Date) => actualByDate.get(date.getTime()) ?? sellableRooms(totalRooms, closures, date)
}

/**
 * 日の稼働率。取り込みで稼働率が来ていない日も、販売室数が分かれば販売可能室数で割って出す
 * （月の集計は販売室数から出すので、日の表・グラフだけ空欄になるのを防ぐ）
 */
export function dayOccupancy(
  day: { occupancy: number | null; soldRooms: number | null; availableRooms?: number | null } | null | undefined,
  fallbackRooms: number
): number | null {
  if (!day) return null
  return day.occupancy ?? (day.soldRooms == null ? null : roundRate(kpiRatio(day.soldRooms, day.availableRooms ?? fallbackRooms)))
}

/** 期間（from から days 日）の販売可能室数の合計 */
export function sellableRoomNights(sellableOf: (date: Date) => number, from: Date, days: number): number {
  let total = 0
  for (let i = 0; i < days; i++) total += sellableOf(new Date(from.getTime() + i * DAY_MS))
  return total
}
