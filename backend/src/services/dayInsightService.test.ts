import { describe, expect, it } from 'vitest'
import { similarDayValues } from './dayInsightService.js'

describe('similarDayValues', () => {
  // 内訳取り込みが作る親行は実績値を持たない。行があるだけで結果の出た日にしてはいけない
  it('実績値の無い親行だけの日は結果の出た日にしない', () => {
    const v = similarDayValues(
      { soldRooms: null, occupancy: null, adr: null, totalRevenue: null },
      { predictedOccupancy: 0.7, predictedAdr: 20000 },
    )
    expect(v.isActual).toBe(false)
    expect(v.occupancy).toBe(0.7)
    expect(v.adr).toBe(20000)
  })

  it('室料不明でも販売室数のある日は結果の出た日。分からない値は予測に差し替えない', () => {
    const v = similarDayValues(
      { soldRooms: 30, occupancy: 0.6, adr: null, totalRevenue: null },
      { predictedOccupancy: 0.7, predictedAdr: 20000 },
    )
    expect(v.isActual).toBe(true)
    expect(v.occupancy).toBe(0.6)
    // 結果の出た日に予測ADRを見せると実績と取り違える
    expect(v.adr).toBeNull()
  })

  it('室数不明でも室料のある日は結果の出た日', () => {
    const v = similarDayValues(
      { soldRooms: null, occupancy: null, adr: null, totalRevenue: 300000 },
      { predictedOccupancy: 0.7, predictedAdr: 20000 },
    )
    expect(v.isActual).toBe(true)
    expect(v.occupancy).toBeNull()
  })

  it('実績行の無い日は予測を出す', () => {
    const v = similarDayValues(null, { predictedOccupancy: 0.7, predictedAdr: 20000 })
    expect(v.isActual).toBe(false)
    expect(v.occupancy).toBe(0.7)
    expect(v.adr).toBe(20000)
  })

  it('実績行も予測も無い日は値を出さない', () => {
    const v = similarDayValues(null, null)
    expect(v.isActual).toBe(false)
    expect(v.occupancy).toBeNull()
    expect(v.adr).toBeNull()
  })
})
