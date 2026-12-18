import type { PricingCalendar } from "@/lib/api/types"

/** A full-month total is only known when every day's input is present. */
export function monthlyOnHand(calendar: PricingCalendar | null) {
  const empty: Record<string, number | null> = { roomRevenue: null, soldRooms: null, adr: null, occupancyRate: null, revPar: null, guests: null, dor: null, guestUnitPrice: null }
  if (!calendar) return empty
  const { year, month, totalRooms, calendar: days } = calendar
  const count = new Date(year, month, 0).getDate()
  const complete = days.length === count && new Set(days.map(d => d.date)).size === count && days.every(d => d.date.startsWith(`${year}-${String(month).padStart(2,"0")}-`))
  const total = (key: "onHandRooms" | "onHandGuests") => complete && days.every(d => d[key] != null) ? days.reduce((sum, d) => sum + d[key]!, 0) : null
  const rooms = total("onHandRooms")
  const guests = total("onHandGuests")
  // 予約の無い日（0室）は売上0と分かる。室数があるのに売上が無い日は、室料不明かどうかをここでは0と決めない
  const revenueKnown = complete && days.every((d) => d.currentRevenue != null || d.onHandRooms === 0)
  const revenue = revenueKnown ? days.reduce((sum, d) => sum + (d.currentRevenue ?? 0), 0) : null
  // ADRの分母は売上に入っている室数。この列を返さないAPI（この列を足す前のバックエンド）では、売上のある日は全室分かるものとして従来どおり数える
  const revenueRooms = complete
    ? days.reduce((sum, d) => sum + (d.currentRevenueRooms ?? (d.currentRevenue != null ? (d.onHandRooms ?? 0) : 0)), 0)
    : null
  // 分母は販売可能室数（故障・休館を除く — A-01）。API が返さない日は客室数
  const capacity = totalRooms && totalRooms > 0 ? days.reduce((sum, d) => sum + (d.availableRooms ?? totalRooms), 0) + Math.max(0, count - days.length) * totalRooms : null
  return { ...empty, roomRevenue: revenue, soldRooms: rooms, guests,
    dor: guests != null && rooms != null && rooms > 0 ? guests / rooms : null,
    guestUnitPrice: guests != null && guests > 0 && revenue != null ? revenue / guests : null,
    adr: revenue != null && revenueRooms != null && revenueRooms > 0 ? revenue / revenueRooms : null,
    occupancyRate: rooms != null && capacity ? rooms / capacity : null,
    revPar: revenue != null && capacity ? revenue / capacity : null }
}
