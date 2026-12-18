import type { PricingCalendar } from "@/lib/api/types"

/** A full-month total is only known when every day's input is present. */
export function monthlyOnHand(calendar: PricingCalendar | null) {
  const empty: Record<string, number | null> = { roomRevenue: null, soldRooms: null, adr: null, occupancyRate: null, revPar: null, guests: null, dor: null, guestUnitPrice: null }
  if (!calendar) return empty
  const { year, month, totalRooms, calendar: days } = calendar
  const count = new Date(year, month, 0).getDate()
  const complete = days.length === count && new Set(days.map(d => d.date)).size === count && days.every(d => d.date.startsWith(`${year}-${String(month).padStart(2,"0")}-`))
  const total = (key: "currentRevenue" | "onHandRooms" | "onHandGuests") => complete && days.every(d => d[key] != null) ? days.reduce((sum, d) => sum + d[key]!, 0) : null
  const revenue = total("currentRevenue")
  const rooms = total("onHandRooms")
  const guests = total("onHandGuests")
  // 分母は販売可能室数（故障・休館を除く — A-01）。API が返さない日は客室数
  const capacity = totalRooms && totalRooms > 0 ? days.reduce((sum, d) => sum + (d.availableRooms ?? totalRooms), 0) + Math.max(0, count - days.length) * totalRooms : null
  return { ...empty, roomRevenue: revenue, soldRooms: rooms, guests,
    dor: guests != null && rooms != null && rooms > 0 ? guests / rooms : null,
    guestUnitPrice: guests != null && guests > 0 && revenue != null ? revenue / guests : null,
    adr: revenue != null && rooms != null && rooms > 0 ? revenue / rooms : null,
    occupancyRate: rooms != null && capacity ? rooms / capacity : null,
    revPar: revenue != null && capacity ? revenue / capacity : null }
}
