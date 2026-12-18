import { describe, expect, it } from 'vitest'
import { onHandRevenueByDate } from './onHandRevenue.js'

const d = (s: string) => new Date(`${s}T00:00:00Z`)

describe('onHandRevenueByDate', () => {
  it('室料を泊数で配り、ADR は室料のある泊だけで出す。範囲外の泊は数えない', () => {
    const map = onHandRevenueByDate(
      [
        { checkInDate: d('2026-12-31'), nights: 2, rooms: 2, revenue: 80000 }, // 1泊 40000（2室）
        { checkInDate: d('2027-01-01'), nights: 1, rooms: 1, revenue: null },
        { checkInDate: d('2027-01-01'), nights: 1, rooms: 1, revenue: 15000 },
      ],
      d('2027-01-01'),
      d('2027-02-01')
    )
    expect(map.has(d('2026-12-31').getTime())).toBe(false)
    expect(map.get(d('2027-01-01').getTime())).toEqual({ rooms: 4, roomsWithRevenue: 3, revenue: 55000, adr: 18333, guests: null })
  })
})
