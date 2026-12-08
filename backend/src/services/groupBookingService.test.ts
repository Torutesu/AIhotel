import { describe, expect, it } from 'vitest'
import { pickupByGroupCode } from './groupBookingService.js'

const d = (s: string) => new Date(`${s}T00:00:00Z`)

describe('pickupByGroupCode', () => {
  it('団体コードごとに実予約の室数（1泊あたりの最大）・室泊・取消・売上をまとめる', () => {
    const rows = [
      { groupCode: 'G1', checkInDate: d('2027-01-10'), nights: 2, rooms: 5, revenue: 100000, cancelledDate: null },
      { groupCode: 'G1', checkInDate: d('2027-01-11'), nights: 1, rooms: 3, revenue: 30000, cancelledDate: null },
      { groupCode: 'G1', checkInDate: d('2027-01-10'), nights: 1, rooms: 2, revenue: 20000, cancelledDate: d('2027-01-01') },
      { groupCode: null, checkInDate: d('2027-01-10'), nights: 1, rooms: 9, revenue: 1, cancelledDate: null },
    ]
    expect(pickupByGroupCode(rows).get('G1')).toEqual({ pickedUpRooms: 8, pickedUpRoomNights: 13, cancelledRoomNights: 2, revenue: 130000 })
    expect(pickupByGroupCode(rows).size).toBe(1)
  })
})
