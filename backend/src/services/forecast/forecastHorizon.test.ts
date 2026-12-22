import { describe, expect, it } from 'vitest'
import { landingHorizonEnd } from './forecastService.js'

describe('landingHorizonEnd', () => {
  const end = (day: string, months: number) => landingHorizonEnd(new Date(`${day}T00:00:00Z`), months).toISOString().slice(0, 10)

  it('着地を出す最後の月の月末まで予測する（途中までの予測を月の予算と比べない）', () => {
    expect(end('2026-12-22', 3)).toBe('2027-03-31')
    expect(end('2027-01-01', 3)).toBe('2027-04-30')
    expect(end('2027-07-01', 3)).toBe('2027-10-31')
  })

  it('90日より短くはしない', () => {
    expect(end('2026-12-22', 0)).toBe('2027-03-22')
  })
})
