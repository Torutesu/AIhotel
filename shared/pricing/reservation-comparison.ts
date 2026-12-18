/** Registered reservation ledger reconstructed at the end of a calendar day. */
export interface BookingLedgerRow {
  bookedDate: string; checkInDate: string; cancelledDate: string | null
  nights: number; rooms: number; revenue: number | null; guests: number | null
}
/**
 * 稼働率・RevPAR の分母は販売可能室数（故障・休館を除く — 表示ルール A-01〜A-10）。
 * sellableRoomNights（その月の販売可能室数の合計）が分かれば渡す。無ければ totalRooms × 日数
 */
export function bookingBalance(rows: BookingLedgerRow[], year: number, month: number, asOf: string, totalRooms: number, sellableRoomNights?: number) {
  const start = Date.UTC(year, month - 1, 1), end = Date.UTC(year, month, 1), day = 86400000
  const active = rows.filter(r => r.bookedDate <= asOf && (!r.cancelledDate || r.cancelledDate > asOf))
  let roomNights = 0, revenue = 0, guests = 0, missingRevenue = false, missingGuests = false
  for (const r of active) {
    const arrival = Date.parse(r.checkInDate + 'T00:00:00Z')
    const nights = Math.max(0, (Math.min(end, arrival + r.nights * day) - Math.max(start, arrival)) / day)
    if (!nights) continue
    roomNights += nights * r.rooms
    if (r.revenue == null) missingRevenue = true
    else revenue += r.revenue * nights / r.nights
    if (r.guests == null) missingGuests = true
    else guests += r.guests * nights
  }
  const capacity = sellableRoomNights ?? totalRooms * (end - start) / day
  return { roomNights, revenue: missingRevenue ? null : Math.round(revenue), guests: missingGuests ? null : guests,
    adr: missingRevenue || !roomNights ? null : Math.round(revenue / roomNights),
    occupancy: capacity ? roomNights / capacity : null,
    revPar: missingRevenue || !capacity ? null : Math.round(revenue / capacity) }
}
export type BookingBalance = ReturnType<typeof bookingBalance>
export interface BookingComparison {
  hotelId: string; year: number; month: number; baseDate: string; currentDate: string
  records: number; before: BookingBalance | null; current: BookingBalance | null
  source: 'ledger' | 'sample' | 'snapshot'
  beforeCapturedAt?: string
  currentCapturedAt?: string
}
