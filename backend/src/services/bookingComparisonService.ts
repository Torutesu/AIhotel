import { prisma } from '../lib/prisma.js'
import { todayJst, monthRange } from '../lib/date.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import { soldReservationWhere } from './reservationScope.js'
import { loadSellableRooms, sellableRoomNights } from './capacity.js'
import { bookingBalance, type BookingComparison, type BookingLedgerRow } from '@hotel-revenue-system/shared/pricing'

const DAY_MS = 86400000
// 予約明細の取り込み validation の上限60泊と合わせる。月前に始まった宿泊を拾う下限に使う
const MAX_RESERVATION_NIGHTS = 60

/**
 * 指定宿泊月について、過去の予約日時点と現在の予約残高を比較する。
 * 変更履歴は持たないため、現在登録されている予約明細の予約日・取消日から復元する。
 */
export async function getBookingComparison(
  hotelId: string,
  year: number,
  month: number,
  baseDate: Date
): Promise<BookingComparison> {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  const { start, end } = monthRange(year, month)
  const today = todayJst().toISOString().slice(0, 10)

  // 販売室数に数える予約だけ（ハウスユースは数えない。COMP はホテルの設定 — A-01）
  // 泊数は取り込み validation で60泊まで。月前に始まった宿泊だけを拾う下限に使い、
  // 過去すべての予約明細を毎回読まないようにする。
  const earliestPossibleArrival = new Date(start.getTime() - MAX_RESERVATION_NIGHTS * DAY_MS)
  const records = await prisma.reservation.findMany({
    where: {
      hotelId,
      tenantId: hotel.tenantId,
      checkInDate: { gte: earliestPossibleArrival, lt: end },
      ...soldReservationWhere(hotel.compCountsAsSold),
    },
  })

  // 稼働率・RevPAR の分母は販売可能室数（故障・休館を除く — A-01〜A-10）
  const sellableOf = await loadSellableRooms(hotelId, hotel.totalRooms, start, new Date(end.getTime() - DAY_MS))
  const capacity = sellableRoomNights(sellableOf, start, Math.round((end.getTime() - start.getTime()) / DAY_MS))
  const rows = records
    .filter((r) => r.checkInDate.getTime() + r.nights * DAY_MS > start.getTime())
    .map((r) => ({
      bookedDate: r.bookedDate.toISOString().slice(0, 10),
      checkInDate: r.checkInDate.toISOString().slice(0, 10),
      cancelledDate: r.cancelledDate?.toISOString().slice(0, 10) ?? null,
      nights: r.nights,
      rooms: r.rooms,
      revenue: r.revenue,
      guests: r.guests,
    }))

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
    const historicRows = beforeCapture?.format === 'DGAP_V12' || beforeCapture?.format === 'DGAP_V20'
      ? (await prisma.dgapRevision.findMany({
          where: { tenantId: hotel.tenantId, hotelId, stayDate: { gte: start, lt: end }, capturedAt: { lte: beforeCapture.capturedAt } },
          orderBy: { capturedAt: 'desc' }, distinct: ['reservationCode','stayDate'], select: { projection: true },
        })).map(row => row.projection as unknown as BookingLedgerRow)
      : beforeCapture?.chunks.flatMap((c) => c.rows as unknown as Array<BookingLedgerRow & { usage?: string }>)
      .filter((r) => r.usage !== 'HOUSE_USE' && (r.usage !== 'COMP' || hotel.compCountsAsSold))
    return { hotelId, year, month, baseDate: date, currentDate: today, records: rows.length, source: 'snapshot',
      before: historicRows ? bookingBalance(historicRows, year, month, date, hotel.totalRooms, capacity) : null,
      current: currentCapture ? bookingBalance(rows, year, month, today, hotel.totalRooms, capacity) : null,
      beforeCapturedAt: beforeCapture?.capturedAt.toISOString(), currentCapturedAt: currentCapture?.capturedAt.toISOString() }
  }

  return { hotelId, year, month, baseDate: date, currentDate: today, records: rows.length, source: 'ledger',
    before: rows.length ? bookingBalance(rows, year, month, date, hotel.totalRooms, capacity) : null,
    current: rows.length ? bookingBalance(rows, year, month, today, hotel.totalRooms, capacity) : null,
  }
}
