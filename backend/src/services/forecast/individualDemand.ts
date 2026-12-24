import type { BookingCurvePoint } from './pace.js'

const DAY = 86400000
type Stay = {
  checkInDate: Date; bookedDate: Date; cancelledDate: Date | null; noShow: boolean
  nights: number; rooms: number; guests?: number | null; revenue: number | null
  segment: string; individualConfirmed: boolean
}

// Build comparable individual-only snapshots from explicit PMS records. Never
// subtract group blocks from hotel-wide totals (they may not be picked up).
export function individualDemand(rows: Stay[], start: Date, end: Date, today: Date, capacity: number) {
  const days = new Map<number, { rooms: number; revenue: number; priced: number; otb: number; guests: number; countedRooms: number }>()
  const from = +start - 400 * DAY
  for (const r of rows) {
    if (r.segment !== 'INDIVIDUAL' || !r.individualConfirmed || r.noShow || r.bookedDate > today) continue
    for (let i = 0; i < r.nights; i++) {
      const t = +r.checkInDate + i * DAY
      if (t < from || t > +end) continue
      const cutoff = Math.min(+today, t < +start ? +today - 364 * DAY : +today)
      const live = !r.cancelledDate || r.cancelledDate > today
      const atLead = +r.bookedDate <= cutoff && (!r.cancelledDate || +r.cancelledDate > cutoff)
      if (!live && !atLead) continue
      const day = days.get(t) ?? { rooms: 0, revenue: 0, priced: 0, otb: 0, guests: 0, countedRooms: 0 }
      if (atLead) day.otb += r.rooms
      if (live) {
        day.rooms += r.rooms
        if (r.guests != null && r.guests > 0) {
          day.guests += r.guests
          day.countedRooms += r.rooms
        }
        if (r.revenue != null) {
          day.revenue += r.revenue / r.nights
          day.priced += r.rooms
        }
      }
      days.set(t, day)
    }
  }
  const partyHistory: {date: Date; guests: number; soldRooms: number}[] = []
  const history: {date: Date; occupancy: number}[] = []
  const adrHistory: {date: Date; adr: number}[] = []
  const lastYearSoldByDate = new Map<number, number>()
  const curveByStayDate = new Map<number, BookingCurvePoint[]>()
  const supported = new Set<number>()
  for (const [t, d] of [...days].sort(([a],[b]) => a-b)) {
    const date = new Date(t)
    if (t < +start && t < +today && d.rooms > 0) {
      if (d.countedRooms) partyHistory.push({date, guests: d.guests, soldRooms: d.countedRooms})
      history.push({ date, occupancy: Math.min(1, d.rooms / Math.max(1, capacity)) })
      if (d.priced) adrHistory.push({ date, adr: Math.round(d.revenue / d.priced) })
      lastYearSoldByDate.set(t, d.rooms)
    }
    if (t >= +start && d.rooms > 0) supported.add(t)
    const daysBefore = (t - +today) / DAY + (t < +start ? 364 : 0)
    if (daysBefore >= 0 && d.otb > 0) curveByStayDate.set(t, [{ stayDate: date, daysBefore, roomsBooked: d.otb }])
  }
  return { partyHistory, history, adrHistory, lastYearSoldByDate, curveByStayDate, supported }
}
