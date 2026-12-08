import { describe, expect, it } from 'vitest'
import { buildInventory, historicalGroupWashRates, type InventoryReservation } from './inventory.js'

const d = (s: string) => new Date(`${s}T00:00:00Z`)
const r = (over: Partial<InventoryReservation>): InventoryReservation => ({
  bookedDate: d('2026-11-01'),
  checkInDate: d('2026-12-10'),
  nights: 1,
  rooms: 1,
  cancelledDate: null,
  roomTypeId: 'STD',
  segment: 'INDIVIDUAL',
  groupType: null,
  groupCode: null,
  ...over,
})

describe('buildInventory', () => {
  const roomTypes = [
    { id: 'STD', name: 'スタンダード', code: 'STD', count: 30 },
    { id: 'DX', name: 'デラックス', code: 'DX', count: 10 },
  ]

  it('タイプ別の残室・比較時点からの増減・故障部屋・個人と団体・wash と残室想定', () => {
    const [day] = buildInventory({
      start: d('2026-12-10'),
      days: 1,
      today: d('2026-12-08'),
      compareDays: 7,
      totalRooms: 40,
      roomTypes,
      closures: [
        { startDate: d('2026-12-09'), endDate: d('2026-12-11'), rooms: 2, roomTypeId: 'DX' },
        { startDate: d('2026-12-10'), endDate: d('2026-12-10'), rooms: 1, roomTypeId: null },
      ],
      reservations: [
        r({ rooms: 5 }), // 1週間前から
        r({ rooms: 3, bookedDate: d('2026-12-05') }), // この1週間の予約
        r({ rooms: 4, cancelledDate: d('2026-12-04') }), // この1週間に取消（比較時点では予約済み）
        r({ rooms: 2, roomTypeId: 'DX', segment: 'GROUP', groupType: '修学旅行', checkInDate: d('2026-12-09'), nights: 3 }),
        r({ rooms: 10, roomTypeId: 'DX', segment: 'GROUP', groupType: '一般団体', bookedDate: d('2026-12-03') }),
        r({ rooms: 1, roomTypeId: null }), // タイプなし
      ],
      washRateOf: (x) => (x.groupType === '一般団体' ? 0.2 : 0),
    })
    expect(day.types).toEqual([
      { id: 'STD', remaining: 22, diff: 1, outOfOrder: 0 }, // 30 − 8。1週間前は 30 − 9
      { id: 'DX', remaining: -4, diff: -10, outOfOrder: 2 }, // 10 − 2 − 12（売り越し）
    ])
    expect(day.unassignedBooked).toBe(1)
    expect(day.totalOutOfOrder).toBe(3)
    expect(day.totalRemaining).toBe(40 - 3 - 21)
    expect(day.totalDiff).toBe(-9) // +3 +10 の予約、−4 の取消
    expect(day.individualBooked).toBe(9)
    expect(day.group).toEqual({ booked: 12, wash: 2, expected: 10 })
    expect(day.segments['一般団体']).toEqual({ booked: 10, wash: 2, expected: 8 })
    expect(day.sellable).toBe(day.totalRemaining + 2)
    expect(day.dow).toBe(4)
  })
})

describe('historicalGroupWashRates', () => {
  it('到着30日前に予約済みだった団体の室数のうち、取消・ノーショーになった割合。少ない種別は出さない', () => {
    const today = d('2026-12-08')
    const rows = [
      r({ segment: 'GROUP', groupType: 'AGT', rooms: 20, checkInDate: d('2026-10-01'), bookedDate: d('2026-07-01') }),
      r({ segment: 'GROUP', groupType: 'AGT', rooms: 5, checkInDate: d('2026-10-01'), bookedDate: d('2026-07-01'), cancelledDate: d('2026-09-25') }),
      r({ segment: 'GROUP', groupType: 'AGT', rooms: 5, checkInDate: d('2026-10-01'), bookedDate: d('2026-07-01'), noShow: true }),
      // 30日前より後の予約・30日前までの取消は数えない
      r({ segment: 'GROUP', groupType: 'AGT', rooms: 50, checkInDate: d('2026-10-01'), bookedDate: d('2026-09-20') }),
      r({ segment: 'GROUP', groupType: 'AGT', rooms: 50, checkInDate: d('2026-10-01'), bookedDate: d('2026-07-01'), cancelledDate: d('2026-08-01') }),
      r({ segment: 'GROUP', groupType: '修学旅行', rooms: 5, checkInDate: d('2026-10-01'), bookedDate: d('2026-07-01') }),
      r({ segment: 'INDIVIDUAL', rooms: 99, checkInDate: d('2026-10-01'), bookedDate: d('2026-07-01'), cancelledDate: d('2026-09-30') }),
    ]
    const rates = historicalGroupWashRates(rows, today)
    expect(rates.get('AGT')).toBe(Math.round((10 / 30) * 1000) / 1000)
    expect(rates.has('修学旅行')).toBe(false)
  })
})
