import { describe, it, expect } from 'vitest'
import { assessFreshness } from './dataFreshnessService.js'

const today = new Date('2026-12-08T00:00:00Z')

describe('assessFreshness (P2-1)', () => {
  it('今日・昨日の予約の取り込みと、前日・前々日の実績は新しい', () => {
    const f = assessFreshness({ latestBookingAt: new Date('2026-12-06T16:00:00Z'), latestActualDate: new Date('2026-12-06T00:00:00Z') }, today)
    // 12/6 16:00 UTC は JST 12/7 1:00 → 1日前
    expect(f).toMatchObject({ bookingAgeDays: 1, actualLagDays: 2, staleBooking: false, staleActuals: false, reasons: [] })
  })
  it('2日前で止まった予約と、3日前までの実績は古い', () => {
    const f = assessFreshness({ latestBookingAt: new Date('2026-12-06T01:00:00Z'), latestActualDate: new Date('2026-12-05T00:00:00Z') }, today)
    expect(f.staleBooking).toBe(true)
    expect(f.staleActuals).toBe(true)
    expect(f.reasons).toHaveLength(2)
  })
  it('一度も取り込んでいないデータは対象外', () => {
    expect(assessFreshness({ latestBookingAt: null, latestActualDate: null }, today).reasons).toEqual([])
  })
})
