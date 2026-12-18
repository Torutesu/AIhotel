import { describe, it, expect } from 'vitest'
import { computeDailyMetrics, dailyRoomImportValues, findImportRowErrors, otaChannelImportValues } from './importsService.js'

describe('computeDailyMetrics（#82）', () => {
  it('客室数から稼働率・ADR・RevPAR を算出する', () => {
    expect(computeDailyMetrics(80, 1_600_000, 100)).toEqual({ occupancy: 0.8, adr: 20_000, revPar: 16_000 })
  })

  it('販売室数が0の日は ADR を出さない', () => {
    expect(computeDailyMetrics(0, 0, 100)).toEqual({ occupancy: 0, adr: null, revPar: 0 })
  })

  it('販売可能室数が0の日（休館）は稼働率・RevPAR を出さない（A-10）', () => {
    expect(computeDailyMetrics(0, 0, 0)).toEqual({ occupancy: null, adr: null, revPar: null })
  })
})

describe('findImportRowErrors（#82）', () => {
  it('日付の重複・客室数超過・室数0で売上ありを行番号つきで返す', () => {
    const errors = findImportRowErrors(
      [
        { date: '2026-09-01', soldRooms: 50, totalRevenue: 1_000_000 },
        { date: '2026-09-02', soldRooms: 120, totalRevenue: 1_000_000 },
        { date: '2026-09-01', soldRooms: 0, totalRevenue: 5_000 },
      ],
      100,
      '2026-09-10'
    )
    expect(errors).toEqual([
      { field: 'rows.1.soldRooms', message: '販売室数 120 がホテルの客室数 100 を超えています' },
      { field: 'rows.2.date', message: '日付 2026-09-01 が 1 行目と重複しています' },
      { field: 'rows.2.totalRevenue', message: '販売室数が0なのに室料売上があります' },
    ])
  })

  it('未来の日付は実績として受け付けない', () => {
    expect(findImportRowErrors([{ date: '2026-09-11', soldRooms: 1, totalRevenue: 1 }], 100, '2026-09-10')).toEqual([
      { field: 'rows.0.date', message: '日付 2026-09-11 は今日 2026-09-10 より後です（実績は今日まで）' },
    ])
  })

  it('問題が無ければ空配列', () => {
    expect(findImportRowErrors([{ date: '2026-09-01', soldRooms: 100, totalRevenue: 0 }], 100, '2026-09-10')).toEqual([])
  })
})

describe('dailyRoomImportValues（R-4-4）', () => {
  it('販売室数・室料売上は片方の修正でも2項目そろえて更新値にする', () => {
    expect(
      dailyRoomImportValues(
        { date: '2026-09-01', roomTypeCode: 'STD', soldRooms: null },
        { soldRooms: 10, revenue: 100_000 }
      )
    ).toEqual({ soldRooms: null, revenue: 100_000 })
  })

  it('実績の2項目をどちらも送らなければ更新値に入れない', () => {
    expect(
      dailyRoomImportValues(
        { date: '2026-09-01', roomTypeCode: 'STD', priceRank: null },
        { soldRooms: 10, revenue: 100_000 }
      )
    ).toEqual({ priceRank: null })
  })
})

describe('otaChannelImportValues（R-4-4）', () => {
  it('販売室数・室料売上は片方の修正でも2項目そろえ、ADR を出す', () => {
    expect(
      otaChannelImportValues(
        { date: '2026-09-01', channel: 'RAKUTEN', roomsSold: 20 },
        { roomsSold: 10, revenue: 100_000 }
      )
    ).toEqual({ roomsSold: 20, revenue: 100_000, adr: 5_000 })
  })

  it('実績の2項目をどちらも送らなければ更新値に入れない', () => {
    expect(
      otaChannelImportValues(
        { date: '2026-09-01', channel: 'RAKUTEN', campaignFlag: false },
        { roomsSold: 10, revenue: 100_000 }
      )
    ).toEqual({ campaignFlag: false })
  })

  it('売上か室数が無ければ ADR は null', () => {
    expect(otaChannelImportValues({ date: '2026-09-01', channel: 'RAKUTEN', roomsSold: null, revenue: 100_000 })).toEqual({
      roomsSold: null,
      revenue: 100_000,
      adr: null,
    })
  })
})
