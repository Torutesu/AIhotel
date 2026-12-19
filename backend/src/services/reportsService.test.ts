import { describe, it, expect } from 'vitest'
import { dataVersionKey, isReportCacheable, monthsElapsedSince, periodMonths, reportCacheDataVersion, reportStorageKey, totalPeriod } from './reportsService.js'

const today = new Date(Date.UTC(2026, 8, 11)) // 2026-09-11

describe('monthsElapsedSince (C-2)', () => {
  it('当月は0', () => {
    expect(monthsElapsedSince(2026, 9, today)).toBe(0)
  })

  it('前月は1、2か月前は2', () => {
    expect(monthsElapsedSince(2026, 8, today)).toBe(1)
    expect(monthsElapsedSince(2026, 7, today)).toBe(2)
  })

  it('年をまたいでも数えられる', () => {
    expect(monthsElapsedSince(2025, 9, today)).toBe(12)
    expect(monthsElapsedSince(2025, 12, today)).toBe(9)
  })

  it('未来月は負数', () => {
    expect(monthsElapsedSince(2026, 10, today)).toBe(-1)
  })
})

describe('isReportCacheable (C-2)', () => {
  it('当月はキャッシュしない', () => {
    expect(isReportCacheable(2026, 9, today)).toBe(false)
  })

  it('直近2か月（前月・2か月前）はキャッシュしない', () => {
    expect(isReportCacheable(2026, 8, today)).toBe(false)
    expect(isReportCacheable(2026, 7, today)).toBe(false)
  })

  it('3か月前以降はキャッシュする', () => {
    expect(isReportCacheable(2026, 6, today)).toBe(true)
    expect(isReportCacheable(2025, 12, today)).toBe(true)
  })

  it('未来月はキャッシュしない', () => {
    expect(isReportCacheable(2026, 10, today)).toBe(false)
  })

  it('年をまたぐ境界（1月表示・前年11月）でも正しく判定する', () => {
    const jan = new Date(Date.UTC(2026, 0, 15)) // 2026-01-15
    expect(isReportCacheable(2025, 12, jan)).toBe(false) // 1か月前
    expect(isReportCacheable(2025, 11, jan)).toBe(false) // 2か月前
    expect(isReportCacheable(2025, 10, jan)).toBe(true) // 3か月前
  })
})

describe('dataVersionKey (C-2)', () => {
  it('updatedAt が変わるとキーが変わる（再生成される）', () => {
    const a = dataVersionKey(new Date('2026-06-30T10:00:00Z'))
    const b = dataVersionKey(new Date('2026-07-01T10:00:00Z'))
    expect(a).not.toBe(b)
  })

  it('同じ updatedAt なら同じキー（キャッシュが効く）', () => {
    const d = new Date('2026-06-30T10:00:00Z')
    expect(dataVersionKey(d)).toBe(dataVersionKey(new Date(d)))
  })

  it('元データが無い場合は v0', () => {
    expect(dataVersionKey(null)).toBe('v0')
    expect(dataVersionKey(null, undefined, null)).toBe('v0')
  })

  it('予算やホテル設定だけが更新されてもキーが変わる（R-4）', () => {
    const daily = new Date('2026-06-30T10:00:00Z')
    const before = dataVersionKey(daily, new Date('2026-06-30T09:00:00Z'), null)
    const budgetUpdated = dataVersionKey(daily, new Date('2026-07-05T09:00:00Z'), null)
    const hotelUpdated = dataVersionKey(daily, null, new Date('2026-07-06T09:00:00Z'))

    expect(before).not.toBe(budgetUpdated)
    expect(before).not.toBe(hotelUpdated)
  })

  it('最大の updatedAt が採用される（引数の順序に依存しない）', () => {
    const a = new Date('2026-06-01T00:00:00Z')
    const b = new Date('2026-07-01T00:00:00Z')
    expect(dataVersionKey(a, b)).toBe(dataVersionKey(b, a))
    expect(dataVersionKey(a, b)).toBe(`v${b.getTime()}`)
  })
})

describe('reportStorageKey', () => {
  it('生成版をキーに入れ、計算変更前に作ったキャッシュと同じキーにしない', () => {
    const key = reportStorageKey('hotel-1', 2026, 6, 'pdf', reportCacheDataVersion('v123-c0'))
    expect(key).toBe('reports/v2/hotel-1/2026-6-gen2-v123-c0.pdf')
    expect(key).not.toBe('reports/v2/hotel-1/2026-6-v123-c0.pdf')
  })
})

describe('期間レポート', () => {
  it('年をまたいで月を並べる', () => {
    expect(periodMonths(2026, 11, 3)).toEqual([
      { year: 2026, month: 11 },
      { year: 2026, month: 12 },
      { year: 2027, month: 1 },
    ])
  })

  it('ADR・稼働率・RevPAR は合計から出し直し、予算は全部の月にあるときだけ比べる', () => {
    const row = (roomRevenue: number, soldRooms: number, roomNights: number, budgetRevenue: number | null) => ({
      year: 2026,
      month: 1,
      roomRevenue,
      soldRooms,
      roomNights,
      revenueSoldRooms: soldRooms,
      revenueForAdr: roomRevenue,
      revenueRoomNights: roomNights,
      adr: 0,
      occupancyRate: 0,
      revPar: 0,
      guests: soldRooms * 2,
      daysWithActuals: 30,
      budgetRevenue,
      budgetRatio: null,
      lastYearRevenue: 1000,
      lastYearRatio: null,
    })
    const total = totalPeriod([row(1_000_000, 100, 200, 900_000), row(3_000_000, 150, 300, null)])
    expect(total).toMatchObject({ roomRevenue: 4_000_000, soldRooms: 250, adr: 16000, occupancyRate: 0.5, revPar: 8000, guests: 500, daysWithActuals: 60 })
    expect(total.budgetRevenue).toBeNull()
    expect(total.budgetRatio).toBeNull()
    expect(total.lastYearRevenue).toBe(2000)
  })

  it('期間合計でも室料の分かる室数・室泊だけを ADR・RevPAR の分母にする', () => {
    const row = {
      year: 2026,
      month: 1,
      roomRevenue: 1_000_000,
      soldRooms: 100,
      roomNights: 200,
      revenueSoldRooms: 50,
      revenueForAdr: 1_000_000,
      revenueRoomNights: 100,
      adr: 0,
      occupancyRate: 0,
      revPar: 0,
      guests: 100,
      daysWithActuals: 30,
      budgetRevenue: null,
      budgetRatio: null,
      lastYearRevenue: null,
      lastYearRatio: null,
    }
    expect(totalPeriod([row])).toMatchObject({ adr: 20_000, occupancyRate: 0.5, revPar: 10_000 })
  })

  it('期間合計でも室数の分からない室料はADRの分子に入れない', () => {
    const row = {
      year: 2026,
      month: 1,
      roomRevenue: 900_000,
      soldRooms: 30,
      roomNights: 60,
      revenueSoldRooms: 30,
      revenueForAdr: 600_000,
      revenueRoomNights: 120,
      adr: 0,
      occupancyRate: 0,
      revPar: 0,
      guests: 30,
      daysWithActuals: 2,
      budgetRevenue: null,
      budgetRatio: null,
      lastYearRevenue: null,
      lastYearRatio: null,
    }
    expect(totalPeriod([row]).adr).toBe(20_000)
  })
})

describe('CSV report', () => {
 it('BOM、引用符・改行、数式対策、未登録と0の区別、比率の百分率変換', async () => {
  const { generateReportCsv } = await import('./reportsService.js')
  const csv=generateReportCsv('=HYPERLINK("x")\nホテル', [], [{date:'2030-01-01',dayOfWeek:'火',isWeekend:false,isHoliday:false,occupancy:0.5,adr:0,revPar:null,totalRevenue:0,soldRooms:1,guests:null}]).toString('utf8')
  expect(csv.charCodeAt(0)).toBe(0xfeff)
  expect(csv).toContain('"\'=HYPERLINK(""x"")\nホテル"')
  expect(csv).toContain('2030-01-01,火,50,0,,0,1,,平日,\r\n')
 })
})
