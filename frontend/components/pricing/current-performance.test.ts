import { describe, expect, it } from "vitest"
import { summarizeCurrentPerformance, type CurrentPerformanceDay } from "./current-performance"

// 100室のホテル。1日目: 30室・60万円（通常の実績）、2日目: 室数不明・室料30万円だけ分かる実績
const normalDay: CurrentPerformanceDay = {
  hasActual: true,
  actualOccupancy: 0.3,
  actualAdr: 20_000,
  onHandRooms: 30,
  currentRevenue: 600_000,
  currentRevenueRooms: 30,
  availableRooms: 100,
}
const revenueOnlyDay: CurrentPerformanceDay = {
  hasActual: true,
  actualOccupancy: null,
  actualAdr: null,
  onHandRooms: null,
  currentRevenue: 300_000,
  currentRevenueRooms: 0,
  availableRooms: 100,
}

describe("summarizeCurrentPerformance", () => {
  it("室数不明で室料だけ分かる実績日の室料を売上に入れ、ADRの分子には入れない", () => {
    const result = summarizeCurrentPerformance([normalDay, revenueOnlyDay])
    // 売上90万円・RevPAR = 90万 ÷ 200室日。ADR は室数の分かる1日目だけ（60万 ÷ 30室）
    expect(result.adr).toBe(20_000)
    expect(result.revPar).toBe(4_500)
    expect(result.occupancy).toBe(0.3)
  })

  it("全日が室数不明でも販売可能室数と室料からRevPARだけを算出する", () => {
    expect(summarizeCurrentPerformance([revenueOnlyDay])).toEqual({ adr: null, occupancy: null, revPar: 3000 })
  })

  it("室数の分かる日だけなら従来どおり", () => {
    const result = summarizeCurrentPerformance([normalDay])
    expect(result.adr).toBe(20_000)
    expect(result.revPar).toBe(6_000)
    expect(result.occupancy).toBe(0.3)
  })

  it("結果の出ていない日は入れない", () => {
    const futureDay: CurrentPerformanceDay = {
      hasActual: false,
      actualOccupancy: null,
      actualAdr: null,
      onHandRooms: 10,
      currentRevenue: 200_000,
      currentRevenueRooms: 10,
      availableRooms: 100,
    }
    const result = summarizeCurrentPerformance([normalDay, futureDay])
    expect(result.adr).toBe(20_000)
    expect(result.revPar).toBe(6_000)
  })
})
