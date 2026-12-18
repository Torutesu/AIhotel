import type { PricingCalendarDay } from '@/lib/api'

export interface ComparisonMetric { rooms: number | null; revenue: number | null; revenueRooms?: number | null; capacity: number }
export interface ComparisonTotal { adr: number | null; occupancy: number | null; revenue: number | null }

/** 欠損をゼロで埋めない。ADR は売上の分かる室数で加重し、稼働率は延べ販売可能室数で計算する。 */
export function totalMetrics(values: ComparisonMetric[]): ComparisonTotal {
  const sum = (key: 'rooms' | 'revenue') => values.length && values.every(v => v[key] != null && Number.isFinite(v[key]))
    ? values.reduce((n, v) => n + v[key]!, 0) : null
  const rooms = sum('rooms'), revenue = sum('revenue')
  const revenueRooms = values.length && values.every(v => v.rooms != null && Number.isFinite(v.rooms))
    ? values.reduce((n, v) => n + (v.revenueRooms ?? v.rooms ?? 0), 0)
    : null
  const capacity = values.reduce((n, v) => n + v.capacity, 0)
  return { revenue, adr: revenueRooms != null && revenueRooms > 0 && revenue != null ? revenue / revenueRooms : null, occupancy: rooms != null && capacity > 0 ? rooms / capacity : null }
}

export function dayMetric(day: PricingCalendarDay, capacity: number, mode: 'budget' | 'current' | 'recommended', predictionCapacity = capacity): ComparisonMetric {
  if (mode === 'budget') return { capacity, rooms: day.budgetRooms, revenue: day.budgetRevenue }
  if (mode === 'current') return { capacity, rooms: day.onHandRooms, revenue: day.currentRevenue, revenueRooms: day.currentRevenueRooms ?? null }
  // 過去は変更不可。月合計には予測でなく結果を使う（呼び出し側でモードを指定）。
  // タイプ別APIの予測稼働率は販売可能室数ベースなので、室数へ戻すときだけ predictionCapacity を使う
  return { capacity, rooms: day.predictedOccupancy == null ? null : Math.round(day.predictedOccupancy * predictionCapacity), revenue: day.expectedRevenue }
}

/** 既存の日別試算と同じ価格弾力性モデル。タイプ別予約が未取得なら下限を推測しない。 */
export function changedMetric(day: PricingCalendarDay, capacity: number, price: number | null, elasticity: number, predictionCapacity = capacity): ComparisonMetric {
  if (price == null || price <= 0 || day.recommendedPrice == null || day.recommendedPrice <= 0 || day.predictedAdr == null || day.predictedOccupancy == null || day.onHandRooms == null) {
    return { capacity, rooms: null, revenue: null }
  }
  const adr = Math.round(day.predictedAdr * price / day.recommendedPrice)
  const ratio = day.predictedAdr > 0 ? adr / day.predictedAdr : 1
  const floor = predictionCapacity > 0 ? Math.min(1, day.onHandRooms / predictionCapacity) : 0
  const occupancy = Math.round(Math.max(floor, Math.min(1, day.predictedOccupancy * Math.pow(ratio, -elasticity))) * 1000) / 1000
  const rooms = Math.round(occupancy * predictionCapacity)
  return { capacity, rooms, revenue: Math.round(rooms * adr) }
}
