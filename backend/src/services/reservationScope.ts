import type { Prisma, ReservationUsage } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { NotFoundError } from '../middlewares/errorHandler.js'

// 予約明細のうち、販売室数・売上の集計に数えるもの（はいむるぶし導入計画 P1-8、A-01）。
// ハウスユースは数えない。COMP（無料提供）はホテルの設定 compCountsAsSold で決める（売上は 0 のまま）。

export function soldUsages(compCountsAsSold: boolean): ReservationUsage[] {
  return compCountsAsSold ? ['SALE', 'COMP'] : ['SALE']
}

export function soldReservationWhere(compCountsAsSold: boolean): Prisma.ReservationWhereInput {
  return { usage: { in: soldUsages(compCountsAsSold) } }
}

/** 予約明細を集計するホテル（客室数と COMP の扱い） */
export async function loadReservationHotel(hotelId: string): Promise<{ totalRooms: number; compCountsAsSold: boolean }> {
  const hotel = await prisma.hotel.findFirst({
    where: { id: hotelId, isActive: true },
    select: { totalRooms: true, compCountsAsSold: true },
  })
  if (!hotel) throw new NotFoundError('ホテル')
  return hotel
}
