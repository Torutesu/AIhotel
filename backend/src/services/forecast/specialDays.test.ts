import { describe, it, expect } from 'vitest'
import { holidayRunWith, isDayOffWith, specialDayName, type DayClassOverrides, type DayClassValue } from './specialDays.js'
import { dayCategoryOf } from '../dayTypeService.js'
import { weekendPredicate } from '../dayClassService.js'
import { computeWeekendAdjustment } from './ruleBasedForecaster.js'

// 日の区分の手動指定（休前日・休日・平日）を反映した判定

const d = (s: string) => new Date(`${s}T00:00:00Z`)
const overrides = (entries: Array<[string, DayClassValue]>): DayClassOverrides => new Map(entries.map(([k, v]) => [d(k).getTime(), v]))
const FRI_SAT = [5, 6]

describe('specialDayName（指定あり）', () => {
  it('指定が無ければ従来どおり（祝前日・祝日）', () => {
    expect(specialDayName(d('2026-07-19'), overrides([]))).toBe('祝前日')
    expect(specialDayName(d('2026-07-20'), overrides([]))).toBe('海の日')
  })

  it('休前日の指定は特日「休前日（指定）」、休日の指定は「休日（指定）」で前の泊が祝前日になる', () => {
    const o = overrides([['2026-06-10', 'HOLIDAY_EVE'], ['2026-06-17', 'HOLIDAY']])
    expect(specialDayName(d('2026-06-10'), o)).toBe('休前日（指定）')
    expect(specialDayName(d('2026-06-17'), o)).toBe('休日（指定）')
    expect(specialDayName(d('2026-06-16'), o)).toBe('祝前日')
  })

  it('平日の指定は祝日・お盆でも特日にせず、祝日を平日にすると前の泊も祝前日でなくなる', () => {
    const o = overrides([['2026-07-20', 'WEEKDAY'], ['2026-08-14', 'WEEKDAY']])
    expect(specialDayName(d('2026-07-20'), o)).toBeNull()
    expect(specialDayName(d('2026-07-19'), o)).toBeNull()
    expect(specialDayName(d('2026-08-14'), o)).toBeNull()
    expect(specialDayName(d('2026-08-13'), o)).toBe('お盆')
  })
})

describe('休日・連休の並び（指定あり）', () => {
  it('休日の指定で連休が伸び、平日の指定で切れる', () => {
    // 2026-11-21(土)〜23(月・勤労感謝の日) の3連休。24(火) を休日にすると4連休
    const longer = overrides([['2026-11-24', 'HOLIDAY']])
    expect(isDayOffWith(d('2026-11-24'), longer)).toBe(true)
    expect(holidayRunWith(d('2026-11-20'), longer)).toMatchObject({ beforeDayOff: true, daysOffAhead: 4 })
    const cut = overrides([['2026-11-23', 'WEEKDAY']])
    expect(holidayRunWith(d('2026-11-20'), cut)).toMatchObject({ daysOffAhead: 2 })
  })

  it('休前日の指定がある泊は、翌日が平日でも翌日が休みの泊として扱う', () => {
    const o = overrides([['2026-06-10', 'HOLIDAY_EVE']])
    expect(holidayRunWith(d('2026-06-10'), o)).toMatchObject({ beforeDayOff: true, daysOffAhead: 1 })
    expect(holidayRunWith(d('2026-06-10'), overrides([]))).toMatchObject({ beforeDayOff: false })
  })
})

describe('dayCategoryOf（指定あり）', () => {
  it('平日の指定は週末・祝日より優先、休前日・休日の指定は特日。特殊日のイベントはいつも特日', () => {
    const o = overrides([['2026-06-12', 'WEEKDAY'], ['2026-06-10', 'HOLIDAY_EVE'], ['2026-06-11', 'HOLIDAY']])
    expect(dayCategoryOf(d('2026-06-12'), FRI_SAT, [], o)).toBe('weekday') // 金曜
    expect(dayCategoryOf(d('2026-06-10'), FRI_SAT, [], o)).toBe('special')
    expect(dayCategoryOf(d('2026-06-11'), FRI_SAT, [], o)).toBe('special')
    expect(dayCategoryOf(d('2026-06-12'), FRI_SAT, [{ startDate: d('2026-06-12'), endDate: d('2026-06-12') }], o)).toBe('special')
    expect(dayCategoryOf(d('2026-06-13'), FRI_SAT, [], o)).toBe('weekend')
  })
})

describe('週末補正（指定あり）', () => {
  it('休前日の指定・翌日が休日の指定の泊は週末扱い、平日の指定は週末扱いしない', () => {
    const isWeekend = weekendPredicate(
      FRI_SAT,
      overrides([['2026-06-10', 'HOLIDAY_EVE'], ['2026-06-12', 'WEEKDAY'], ['2026-06-13', 'HOLIDAY'], ['2026-06-15', 'HOLIDAY']])
    )
    expect(computeWeekendAdjustment(d('2026-06-10'), isWeekend)).toBeGreaterThan(0) // 水曜（休前日の指定）
    expect(computeWeekendAdjustment(d('2026-06-12'), isWeekend)).toBe(0) // 金曜（平日の指定。翌日が休日の指定でも平日）
    expect(computeWeekendAdjustment(d('2026-06-13'), isWeekend)).toBeGreaterThan(0) // 土曜（休日の指定でも土曜泊の補正は残る）
    expect(computeWeekendAdjustment(d('2026-06-14'), isWeekend)).toBeGreaterThan(0) // 日曜（翌日の月曜が休日の指定）
    expect(computeWeekendAdjustment(d('2026-06-15'), isWeekend)).toBe(0) // 月曜（休日の指定。翌日は平日）
    expect(computeWeekendAdjustment(d('2026-06-19'), isWeekend)).toBeGreaterThan(0) // 指定の無い金曜
    expect(computeWeekendAdjustment(d('2026-06-19'), FRI_SAT)).toBeGreaterThan(0) // 曜日の一覧も従来どおり
  })
})
