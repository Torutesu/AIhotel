import { describe, expect, it } from "vitest"
import { periodRate } from "./competitor-meal"

const base = { sampleSize: 1, medianPrice: 100, minPrice: 100, maxPrice: 100 }
const obs = (day: number, price: number, stale = false, source = "jtb-breakfast") => ({
  date: "2027-01-0" + day, price, stale, source, observedAt: "2026-12-2" + day + "T01:00:00Z",
})
const hotel = {
  ...base, id: "a", name: "A", category: null,
  breakfastReference: [obs(1, 201), obs(2, 150, false, "official-breakfast"), obs(3, 500, true), obs(4, 0), obs(5, 99, false, "unknown")],
}
describe("periodRate", () => {
  it("uses verified breakfast only for two guests and leaves source prices intact", () => {
    expect(periodRate(hotel, 2, false)).toMatchObject({
      breakfast: true, sampleSize: 2, medianPrice: 176, minPrice: 150, maxPrice: 201,
      lastObservedAt: hotel.breakfastReference[1].observedAt,
    })
    expect(periodRate(hotel, 1, false)).toMatchObject({ ...base, breakfast: false })
    expect(periodRate(hotel, 3, false).sampleSize).toBe(0)
    expect(periodRate(hotel, 2, true).medianPrice).toBeNull()
  })
  it("never mixes meal plans across dates or uses expired observations", () => {
    expect(periodRate({ ...hotel, byOccupancy: { 2: base } }, 2, false)).toMatchObject({ ...base, breakfast: false })
    expect(periodRate({ ...hotel, breakfastReference: [obs(1, 100, true)] }, 2, false).sampleSize).toBe(0)
    expect(periodRate({ ...hotel, breakfastReference: [obs(1, 123)] }, 2, false).medianPrice).toBe(123)
  })
})
it("楽天の通常朝食プランだけを参考集計に使う", () => {
  const c = { ...hotel, breakfastReference: [obs(1, 500, false, "rakuten-breakfast")] }
  expect(periodRate(c, 2, false).medianPrice).toBe(500)
  expect(periodRate(c, 2, true).sampleSize).toBe(0)
})
it("じゃらん通常朝食料金を素泊まりと混ぜない", () => {
  const c = { ...hotel, breakfastReference: [obs(1, 85800, false, "jalan-breakfast")] }
  expect(periodRate(c, 2, false).medianPrice).toBe(85800)
  expect(periodRate(c, 2, true).sampleSize).toBe(0)
})
