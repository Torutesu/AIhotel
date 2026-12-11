import { prisma } from '../lib/prisma.js'
import { todayJst, monthRange } from '../lib/date.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import { soldReservationWhere } from './reservationScope.js'
import { loadSellableRooms, sellableRoomNights } from './capacity.js'
import { bookingBalance, type BookingComparison, type BookingLedgerRow } from '@hotel-revenue-system/shared/pricing'

export async function getBookingComparison(hotelId: string, year: number, month: number, baseDate: Date): Promise<BookingComparison> {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  const { start, end } = monthRange(year, month)
  const today = todayJst().toISOString().slice(0, 10)
  // 販売室数に数える予約だけ（ハウスユースは数えない。COMP はホテルの設定 — A-01）
  const records = await prisma.reservation.findMany({
    where: { hotelId, tenantId: hotel.tenantId, checkInDate: { lt: end }, ...soldReservationWhere(hotel.compCountsAsSold) },
  })
  // 稼働率・RevPAR の分母は販売可能室数（故障・休館を除く — A-01〜A-10）
  const sellableOf = await loadSellableRooms(hotelId, hotel.totalRooms, start, new Date(end.getTime() - 86400000))
  const capacity = sellableRoomNights(sellableOf, start, Math.round((end.getTime() - start.getTime()) / 86400000))
  const rows = records.filter(r => r.checkInDate.getTime() + r.nights * 86400000 > start.getTime()).map(r => ({ ...r,
    bookedDate: r.bookedDate.toISOString().slice(0, 10), checkInDate: r.checkInDate.toISOString().slice(0, 10),
    cancelledDate: r.cancelledDate?.toISOString().slice(0, 10) ?? null }))
  const date = baseDate.toISOString().slice(0, 10)
  const endOfBaseDay = new Date(Date.parse(date) + 86400000 - 9 * 3600000)
  const startOfBaseDay = new Date(endOfBaseDay.getTime() - 86400000)
  const where = { hotelId, tenantId: hotel.tenantId, status: { in: ['APPLIED', 'ARCHIVED'] }, stayFrom: { lte: start }, stayTo: { gte: new Date(end.getTime() - 86400000) } }
  const [beforeCapture, currentCapture, anyCapture] = await Promise.all([
    prisma.reservationCapture.findFirst({ where: { ...where, capturedAt: { gte: startOfBaseDay, lt: endOfBaseDay } }, orderBy: { capturedAt: 'desc' }, include: { chunks: true } }),
    prisma.reservationCapture.findFirst({ where: { ...where, status: 'APPLIED' }, orderBy: { capturedAt: 'desc' } }),
    prisma.reservationCapture.findFirst({ where: { hotelId, tenantId: hotel.tenantId, status: 'APPLIED' }, select: { id: true } }),
  ])
  if (anyCapture) {
    const historicRows = beforeCapture?.chunks.flatMap((c) => c.rows as unknown as Array<BookingLedgerRow & { usage?: string }>)
      .filter((r) => r.usage !== 'HOUSE_USE' && (r.usage !== 'COMP' || hotel.compCountsAsSold))
    return { hotelId, year, month, baseDate: date, currentDate: today, records: rows.length, source: 'snapshot',
      before: historicRows ? bookingBalance(historicRows, year, month, date, hotel.totalRooms, capacity) : null,
      current: currentCapture ? bookingBalance(rows, year, month, today, hotel.totalRooms, capacity) : null,
      beforeCapturedAt: beforeCapture?.capturedAt.toISOString(), currentCapturedAt: currentCapture?.capturedAt.toISOString() }
  }

  return { hotelId, year, month, baseDate: date, currentDate: today, records: rows.length, source: 'ledger',
    before: rows.length ? bookingBalance(rows, year, month, date, hotel.totalRooms, capacity) : null,
    current: rows.length ? bookingBalance(rows, year, month, today, hotel.totalRooms, capacity) : null }
}
