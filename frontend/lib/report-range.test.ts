import { describe, it, expect } from "vitest"
import { customRange, fiscalYearRange, quarterRange, rangeLabel } from "./report-range"

describe("レポートの期間", () => {
  it("四半期は年度の起算月から3か月ずつ", () => {
    expect(quarterRange(2026, 5, 4)).toEqual({ fromYear: 2026, fromMonth: 4, months: 3, kind: "quarterly" })
    expect(quarterRange(2027, 2, 4)).toEqual({ fromYear: 2027, fromMonth: 1, months: 3, kind: "quarterly" })
    expect(quarterRange(2026, 12, 1)).toEqual({ fromYear: 2026, fromMonth: 10, months: 3, kind: "quarterly" })
  })
  it("年次は選んだ月を含む年度", () => {
    expect(fiscalYearRange(2027, 2, 4)).toEqual({ fromYear: 2026, fromMonth: 4, months: 12, kind: "annual" })
    expect(rangeLabel(fiscalYearRange(2027, 2, 4))).toBe("2026年4月〜2027年3月")
  })
  it("カスタムは24か月まで", () => {
    expect(customRange("2026-11", "2027-01").range).toEqual({ fromYear: 2026, fromMonth: 11, months: 3, kind: "custom" })
    expect(customRange("2026-11", "2026-10").error).toBe("終わりの月は初めの月以降にしてください")
    expect(customRange("2024-01", "2026-01").error).toBe("期間は24か月までにしてください")
  })
})
