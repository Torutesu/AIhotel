import { prisma } from '../lib/prisma.js'
import { soldReservationWhere } from './reservationScope.js'

const DAY = 86400000
type Stay = {
  checkInDate: Date
  nights: number
  rooms: number
  revenue: number | null
  segment: 'INDIVIDUAL' | 'GROUP'
  individualConfirmed: boolean
  groupType: string | null
}

function bucket() {
  return { roomNights: 0, revenue: 0 }
}
type Bucket = ReturnType<typeof bucket>
function result({ roomNights, revenue }: Bucket) {
  return { roomNights, roomRevenue: roomNights ? Math.round(revenue) : null, adr: roomNights ? Math.round(revenue / roomNights) : null }
}

// Only the nights inside [start,end) contribute. PMS revenue covers all rooms and nights.
export function segmentAdr(rows: Stay[], start: Date, end: Date) {
  const total = bucket(), individual = bucket(), group = bucket()
  const types = new Map<string | null, Bucket>()
  let unknownRoomNights = 0, unpricedRoomNights = 0
  for (const row of rows) {
    const arrival = row.checkInDate.getTime()
    const nights = (Math.min(+end, arrival + row.nights * DAY) - Math.max(+start, arrival)) / DAY
    if (nights <= 0) continue
    const rooms = nights * row.rooms
    if (row.revenue == null) {
      unpricedRoomNights += rooms
      continue
    }
    const revenue = row.revenue * nights / row.nights
    const add = (b: Bucket) => {
      b.roomNights += rooms
      b.revenue += revenue
    }
    add(total)
    if (row.segment === 'GROUP') {
      add(group)
      const key = row.groupType?.trim() || null
      const b = types.get(key) ?? bucket()
      add(b)
      types.set(key, b)
    } else if (row.individualConfirmed) add(individual)
    else unknownRoomNights += rooms
  }
  return {
    total: result(total), individual: result(individual), group: result(group),
    unknownRoomNights, unpricedRoomNights,
    groupTypes: Array.from(types, ([groupType, b]) => ({ groupType, ...result(b) }))
      .sort((a, b) => b.roomNights - a.roomNights),
  }
}

export async function loadSegmentAdr(hotel: { id: string; tenantId: string; compCountsAsSold: boolean }, start: Date, end: Date) {
  const rows = await prisma.reservation.findMany({
    where: {
      hotelId: hotel.id, tenantId: hotel.tenantId, ...soldReservationWhere(hotel.compCountsAsSold),
      cancelledDate: null, noShow: false,
      checkInDate: { gt: new Date(+start - 60 * DAY), lt: end },
    },
    select: {
      checkInDate: true, nights: true, rooms: true, revenue: true,
      segment: true, individualConfirmed: true, groupType: true,
    },
  })
  return segmentAdr(rows, start, end)
}
