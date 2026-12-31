import { describe, it, expect } from 'vitest'
import { roomTypeMixFrom, roomTypeTotalsFrom, toRoomTypeDay } from '@hotel-revenue-system/shared/pricing'
import { computeLandingProjection } from './pricingService.js'

// 着地シミュレーションの積み上げ計算（N-5）。DB に触れない純関数として検証する。

describe('computeLandingProjection', () => {
  const totalRooms = 100

  it('実績と予測を積み上げて着地値を算出する', () => {
    const actuals = [
      { soldRooms: 80, totalRevenue: 800_000 }, // ADR 10,000
      { soldRooms: 90, totalRevenue: 900_000 },
    ]
    const predictions = [
      { predictedOccupancy: 0.5, predictedAdr: 12_000, recommendedPrice: 9_000 },
    ]

    const result = computeLandingProjection(actuals, predictions, totalRooms, 3)

    // 実績 1,700,000 + 予測 50室 × 12,000 = 600,000
    expect(result.projectedRevenue).toBe(2_300_000)
    expect(result.projectedRooms).toBe(220)
    expect(result.projectedAdr).toBe(Math.round(2_300_000 / 220))
    expect(result.projectedOccupancy).toBe(Math.round((220 / 300) * 1000) / 1000)
    expect(result.projectedRevPar).toBe(Math.round(2_300_000 / 300))
    expect(result.actualDays).toBe(2)
    expect(result.predictedDays).toBe(1)
  })

  it('室料の無い実績日は着地ADRの分母に入れない', () => {
    const result = computeLandingProjection(
      [
        { soldRooms: 50, totalRevenue: 500_000 },
        { soldRooms: 50, totalRevenue: null },
      ],
      [],
      totalRooms,
      2
    )
    expect(result.projectedRevenue).toBeNull()
    expect(result.projectedRooms).toBe(100)
    expect(result.projectedAdr).toBe(10_000)
  })

  it('室料0円と室数不明を区別する', () => {
    const free = computeLandingProjection([{soldRooms: 10, totalRevenue: 0}], [], 100, 1)
    expect(free).toMatchObject({projectedRevenue: 0, projectedAdr: 0, projectedRooms: 10})
    const unknown = computeLandingProjection([{soldRooms: null, totalRevenue: 12000}], [], 100, 1)
    expect(unknown).toMatchObject({projectedRevenue: 12000, projectedRooms: null, projectedAdr: null, projectedOccupancy: null})
  })

  it('予測ADRが無い日は推奨価格で代用する', () => {
    const result = computeLandingProjection(
      [],
      [{ predictedOccupancy: 0.8, predictedAdr: null, recommendedPrice: 15_000 }],
      totalRooms,
      1
    )

    expect(result.projectedRevenue).toBe(80 * 15_000)
    expect(result.projectedRooms).toBe(80)
    expect(result.predictedDays).toBe(1)
  })

  it('予測稼働率の無い日は積まず、単価の無い日は室数だけ積んで売上を不明にする（0円で積まない）', () => {
    const result = computeLandingProjection(
      [{ soldRooms: 50, totalRevenue: 500_000 }],
      [
        { predictedOccupancy: null, predictedAdr: 12_000, recommendedPrice: 9_000 },
        { predictedOccupancy: 0.6, predictedAdr: null, recommendedPrice: null },
      ],
      totalRooms,
      3
    )

    expect(result.projectedRevenue).toBeNull()
    expect(result.projectedRevPar).toBeNull()
    expect(result.projectedRooms).toBe(50 + Math.round(totalRooms * 0.6))
    expect(result.projectedAdr).toBe(10_000)
    expect(result.predictedDays).toBe(1)
  })

  it('実績も予測も無ければ着地はすべて null（0円の着地と見せない）', () => {
    const result = computeLandingProjection([], [], totalRooms, 30)

    expect(result).toMatchObject({ projectedRevenue: null, projectedRooms: null, projectedAdr: null, projectedOccupancy: null, projectedRevPar: null })
  })

  it('料金ランク未登録で単価の無い月も、室数と稼働率の着地は出す', () => {
    const days = Array.from({ length: 31 }, () => ({ predictedOccupancy: 0.6, predictedAdr: null, recommendedPrice: null }))
    expect(computeLandingProjection([], days, 156, 31)).toMatchObject({ projectedRooms: 94 * 31, projectedOccupancy: 0.603, projectedRevenue: null, projectedRevPar: null, projectedAdr: null })
  })

  it('客室数が0でもゼロ除算しない', () => {
    const result = computeLandingProjection([{ soldRooms: 0, totalRevenue: 0 }], [], 0, 30)

    expect(result.projectedOccupancy).toBeNull()
    expect(result.projectedRevPar).toBeNull()
  })
})

// 日別価格カレンダーのタイプ切り替え（2026-10-24 の画面修正）
describe('roomTypeTotalsFrom', () => {
  it('部屋の構成比は全部の販売室数、ADR用の室数は室料のある行だけで集計する', () => {
    expect(roomTypeTotalsFrom([
      { roomTypeId: 'a', soldRooms: 10, revenue: 100_000 },
      { roomTypeId: 'a', soldRooms: 10, revenue: null },
      { roomTypeId: 'a', soldRooms: null, revenue: null },
      { roomTypeId: 'b', soldRooms: 10, revenue: 0 },
    ])).toEqual([
      { roomTypeId: 'a', soldRooms: 20, revenue: 100_000, revenueSoldRooms: 10 },
      { roomTypeId: 'b', soldRooms: 10, revenue: 0, revenueSoldRooms: 10 },
    ])
  })

  it('室数の分からない室料はADRの分子に入れない', () => {
    expect(roomTypeTotalsFrom([
      { roomTypeId: 'a', soldRooms: 10, revenue: 100_000 },
      { roomTypeId: 'a', soldRooms: null, revenue: 50_000 },
    ])).toEqual([
      { roomTypeId: 'a', soldRooms: 10, revenue: 100_000, revenueSoldRooms: 10 },
    ])
  })
})

describe('roomTypeMixFrom', () => {
  it('過去の販売室数の比と、ADR の比（このタイプ ÷ 全タイプ）を出す', () => {
    const totals = [
      { roomTypeId: 'a', soldRooms: 40, revenue: 440_000, revenueSoldRooms: 40 }, // ADR 11,000
      { roomTypeId: 'b', soldRooms: 20, revenue: 280_000, revenueSoldRooms: 20 }, // ADR 14,000
    ]
    expect(roomTypeMixFrom(totals, 'b', 0.4)).toEqual({ roomShare: 20 / 60, adrRatio: 14_000 / 12_000 })
  })

  it('実績が無ければ客室数の比・単価は同じとみなし、売れていないタイプは 0 にする', () => {
    expect(roomTypeMixFrom([], 'b', 0.4)).toEqual({ roomShare: 0.4, adrRatio: 1 })
    expect(roomTypeMixFrom([{ roomTypeId: 'a', soldRooms: 10, revenue: 100_000, revenueSoldRooms: 10 }], 'b', 0.4)).toEqual({ roomShare: 0, adrRatio: 1 })
  })

  it('室料が無い日の販売室数は ADR の比の分母に入れない', () => {
    const totals = [
      // 20室売れているが、室料が分かるのは10室だけ。部屋の構成比は20室で、ADR比は10室で出す
      { roomTypeId: 'a', soldRooms: 20, revenue: 100_000, revenueSoldRooms: 10 }, // 室料の分かる分のADR 10,000
      { roomTypeId: 'b', soldRooms: 10, revenue: 200_000, revenueSoldRooms: 10 }, // ADR 20,000
    ]
    expect(roomTypeMixFrom(totals, 'a', 0.5)).toEqual({ roomShare: 20 / 30, adrRatio: 10_000 / 15_000 })
  })
})

describe('toRoomTypeDay', () => {
  const day = {
    date: '2026-11-15',
    predictedOccupancy: 0.7,
    predictedAdr: 11_000,
    recommendedPrice: 12_000,
    recommendedRank: 20,
    budgetRooms: 50,
    budgetOccupancy: 0.5,
    budgetAdr: 10_000,
    budgetRevenue: 500_000,
    onHandRooms: 36,
    currentOccupancy: 0.36,
    actualOccupancy: null,
    actualAdr: null,
    onHandAdr: null,
    currentRevenue: null,
    expectedRevenue: 770_000,
  }
  const mix = { roomShare: 1 / 3, adrRatio: 14_000 / 12_000 }

  it('予算は持たない（null）。先の日の現在値は無く、AI の想定値は販売構成と単価の比で配る。料金ランクはそのまま', () => {
    const result = toRoomTypeDay(day, { count: 40, hotelRooms: 100, mix, actual: null })
    expect(result).toMatchObject({
      budgetRooms: null,
      budgetOccupancy: null,
      budgetAdr: null,
      budgetRevenue: null,
      onHandRooms: null,
      currentOccupancy: null,
      currentRevenue: null,
      currentRevenueRooms: null,
      predictedOccupancy: 0.575, // 70室 × 1/3 = 23室 ÷ 40室
      predictedAdr: 12_833,
      expectedRevenue: Math.round(23 * 11_000 * (14_000 / 12_000)),
      recommendedRank: 20,
      recommendedPrice: 12_000,
    })
  })

  it('結果の出た日はタイプ別の実績（販売室数・売上）から稼働率・ADR を出す', () => {
    const result = toRoomTypeDay(day, { count: 40, hotelRooms: 100, mix, actual: { soldRooms: 20, revenue: 280_000 } })
    expect(result).toMatchObject({
      onHandRooms: 20,
      currentOccupancy: 0.5,
      actualOccupancy: 0.5,
      onHandAdr: 14_000,
      actualAdr: 14_000,
      currentRevenue: 280_000,
      currentRevenueRooms: 20,
    })
  })

  it('室料だけの実績は売上に出し、価格だけの行は予約明細を隠さない', () => {
    const revenueOnly = toRoomTypeDay(day, { count: 40, hotelRooms: 100, mix, actual: { soldRooms: null, revenue: 280_000 } })
    expect(revenueOnly).toMatchObject({ onHandRooms: null, actualAdr: null, currentRevenue: 280_000 })

    const priceOnly = toRoomTypeDay(day, {
      count: 40,
      hotelRooms: 100,
      mix,
      actual: { soldRooms: null, revenue: null },
      onHand: { rooms: 10, revenue: 100_000, revenueRooms: 10 },
    })
    expect(priceOnly).toMatchObject({ onHandRooms: 10, onHandAdr: 10_000, currentRevenue: 100_000 })
  })

  it('先の日の予約は室料の分かる室数を返し、0室の日は売上0にする', () => {
    const partial = toRoomTypeDay(day, { count: 40, hotelRooms: 100, mix, actual: null, onHand: { rooms: 10, revenue: 100_000, revenueRooms: 8 } })
    expect(partial).toMatchObject({ currentRevenue: 100_000, currentRevenueRooms: 8, onHandAdr: 12_500 })
    const empty = toRoomTypeDay(day, { count: 40, hotelRooms: 100, mix, actual: null, onHand: { rooms: 0, revenue: 0, revenueRooms: 0 } })
    expect(empty).toMatchObject({ currentRevenue: 0, currentRevenueRooms: 0 })
  })

  it('予測の稼働率は 100% を超えず、想定売上もこのタイプの室数までで出す', () => {
    const result = toRoomTypeDay({ ...day, predictedOccupancy: 1 }, { count: 10, hotelRooms: 100, mix: { roomShare: 0.5, adrRatio: 1 }, actual: null })
    expect(result.predictedOccupancy).toBe(1)
    // 配ると 50 室になるが、このタイプは 10 室しかない
    expect(result.expectedRevenue).toBe(10 * 11_000)
  })

  it('販売停止で販売可能室数が減っても、AI の予測稼働率はタイプの客室数で割る', () => {
    // 30室のタイプで15室停止。ホテル全体の予測30%・構成比40%なら配分は12室。
    // 稼働率の分母を販売可能な15室にすると80%になり、客室数ベースの予測とずれる
    const result = toRoomTypeDay(
      { ...day, predictedOccupancy: 0.3 },
      { count: 15, totalCount: 30, hotelRooms: 100, mix: { roomShare: 0.4, adrRatio: 1 }, actual: null },
    )
    expect(result.predictedOccupancy).toBe(0.4)
    expect(result.expectedRevenue).toBe(12 * 11_000)
  })
})
