import type { CompetitorAnalysis } from "./api"

type Hotel = CompetitorAnalysis["competitors"][number]
const empty = { sampleSize: 0, minPrice: null, maxPrice: null, medianPrice: null }

// API は宿泊日ごとに最新の観測だけを返す。表示専用で、素泊まりの欠測日を別条件で埋めない。
export function periodRate(c: Hotel, guests: number, roomOnly: boolean) {
  const base = c.byOccupancy?.[guests] ?? (guests === 1 ? c : empty)
  const rows = (c.breakfastReference ?? []).filter(r =>
    r.stale === false && Number.isSafeInteger(r.price) && r.price > 0 &&
    (r.source === "jalan-breakfast" || r.source === "rakuten-breakfast" || r.source === "jtb-breakfast" || r.source === "official-breakfast"))
  if (roomOnly || guests !== 2 || base.sampleSize > 0 || !rows.length) {
    return { ...c, ...base, breakfast: false }
  }
  const prices = rows.map(r => r.price).sort((a, b) => a - b)
  const mid = Math.floor(prices.length / 2)
  return {
    ...c, breakfast: true, sampleSize: prices.length,
    minPrice: prices[0], maxPrice: prices[prices.length - 1],
    medianPrice: prices.length % 2 ? prices[mid] : Math.round((prices[mid - 1] + prices[mid]) / 2),
    lastObservedAt: rows.map(r => r.observedAt).sort().pop(),
  }
}
