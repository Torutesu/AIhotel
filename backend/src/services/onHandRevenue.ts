import { prisma } from '../lib/prisma.js'
import { soldReservationWhere } from './reservationScope.js'

// 先の日の予約（オンハンド）の単価・売上を、取り込んだ予約明細から出す（はいむるぶし導入計画 P2-6「先の日の予約の ADR・売上」）。
// PMS 連携までは「PMS 連携後」と出していたもの。今の時点で取り消されていない予約の泊ごとに、室料 ÷ 泊数 を配る。
// 室料の無い予約は室数だけ数え、ADR は室料のある泊だけで出す。

const DAY_MS = 86_400_000

export interface OnHandRevenueDay {
  /** 予約明細の室数（取り消し済みを除く） */
  rooms: number
  /** 室料のある泊の室数と売上 */
  roomsWithRevenue: number
  revenue: number
  /** 室料のある泊の ADR。無ければ null */
  adr: number | null
  guests: number | null
}

export interface ReservationNight {
  checkInDate: Date
  nights: number
  rooms: number
  revenue: number | null
  guests?: number | null
}

/** 宿泊日ごとの予約の室数・売上（純関数）。from〜to（to を含まない）の泊だけ */
export function onHandRevenueByDate(rows: ReservationNight[], from: Date, to: Date): Map<number, OnHandRevenueDay> {
  const byDate = new Map<number, OnHandRevenueDay>()
  for (const r of rows) {
    const perNight = r.revenue == null ? null : r.revenue / r.nights
    for (let n = 0; n < r.nights; n++) {
      const t = r.checkInDate.getTime() + n * DAY_MS
      if (t < from.getTime() || t >= to.getTime()) continue
      const day = byDate.get(t) ?? { rooms: 0, roomsWithRevenue: 0, revenue: 0, adr: null, guests: 0 }
      day.rooms += r.rooms
      day.guests = day.guests == null || r.guests == null ? null : day.guests + r.guests
      if (perNight != null) {
        day.roomsWithRevenue += r.rooms
        day.revenue += perNight
      }
      byDate.set(t, day)
    }
  }
  for (const day of byDate.values()) {
    day.revenue = Math.round(day.revenue)
    day.adr = day.roomsWithRevenue > 0 ? Math.round(day.revenue / day.roomsWithRevenue) : null
  }
  return byDate
}

/**
 * 今日以降の宿泊日の予約の室数・売上（取り消し済み・ハウスユースを除く。COMP はホテルの設定）。
 * 予約明細が無い日は Map に入らない
 */
export async function loadOnHandRevenue(
  hotelId: string,
  from: Date,
  to: Date,
  compCountsAsSold: boolean,
  /** 指定するとその部屋タイプの予約だけ */
  roomTypeId?: string
): Promise<Map<number, OnHandRevenueDay>> {
  const rows = await prisma.reservation.findMany({
    where: {
      hotelId,
      ...(roomTypeId ? { roomTypeId } : {}),
      ...soldReservationWhere(compCountsAsSold),
      cancelledDate: null,
      checkInDate: { gte: new Date(from.getTime() - 60 * DAY_MS), lt: to },
    },
    select: { checkInDate: true, nights: true, rooms: true, revenue: true, guests: true },
  })
  return onHandRevenueByDate(rows, from, to)
}
