import { prisma } from '../lib/prisma.js'
import { todayJst, monthRange } from '../lib/date.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import { bookingBalance, type BookingComparison } from '@hotel-revenue-system/shared/pricing'

export async function getBookingComparison(hotelId: string, year: number, month: number, baseDate: Date): Promise<BookingComparison> {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  const { start, end } = monthRange(year, month)
  const today = todayJst().toISOString().slice(0, 10)
  const records = await prisma.reservation.findMany({ where: { hotelId, tenantId: hotel.tenantId, checkInDate: { lt: end } } })
  const rows = records.filter(r => r.checkInDate.getTime() + r.nights * 86400000 > start.getTime()).map(r => ({ ...r,
    bookedDate: r.bookedDate.toISOString().slice(0, 10), checkInDate: r.checkInDate.toISOString().slice(0, 10),
    cancelledDate: r.cancelledDate?.toISOString().slice(0, 10) ?? null }))
  const date = baseDate.toISOString().slice(0, 10)
  return { hotelId, year, month, baseDate: date, currentDate: today, records: rows.length, source: 'ledger',
    before: rows.length ? bookingBalance(rows, year, month, date, hotel.totalRooms) : null,
    current: rows.length ? bookingBalance(rows, year, month, today, hotel.totalRooms) : null }
}
