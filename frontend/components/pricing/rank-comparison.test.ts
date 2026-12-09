import { describe, it, expect } from 'vitest'
import { totalMetrics, changedMetric } from './rank-comparison'
import type { PricingCalendarDay } from '@/lib/api'

describe('TOTAL comparison', () => {
  it('ADRを単純平均せず室数加重し、稼働を延べ室数で計算', () => {
    expect(totalMetrics([{rooms:10,revenue:100000,capacity:20},{rooms:30,revenue:600000,capacity:40}])).toEqual({adr:17500,occupancy:40/60,revenue:700000})
  })
  it('欠損をゼロや部分合計にしない。ゼロ実績とは区別', () => {
    expect(totalMetrics([{rooms:null,revenue:null,capacity:20}])).toEqual({adr:null,occupancy:null,revenue:null})
    expect(totalMetrics([{rooms:0,revenue:0,capacity:20}])).toEqual({adr:null,occupancy:0,revenue:0})
    expect(totalMetrics([{rooms:1,revenue:100,capacity:10},{rooms:1,revenue:null,capacity:10}])).toEqual({adr:null,occupancy:0.1,revenue:null})
  })
  it('価格変更の試算は予約済み室数を下回らず、予約未取得なら算出しない', () => {
    const day = {recommendedPrice:10000,predictedAdr:10000,predictedOccupancy:0.8,onHandRooms:60} as PricingCalendarDay
    expect(changedMetric(day,100,20000,1)).toEqual({capacity:100,rooms:60,revenue:1200000})
    expect(changedMetric({...day,onHandRooms:null},100,20000,1).revenue).toBeNull()
    expect(changedMetric(day,100,5000,1).rooms).toBe(100)
  })
})
