import { afterEach, describe, expect, it, vi } from "vitest"
import { act, renderHook } from "@testing-library/react"
import { jstDate, useJstDate } from "./use-jst-date"

afterEach(() => vi.useRealTimers())
describe("日本時間の日付更新", () => {
  it("UTC日付の途中に日本の年が切り替わる", () => {
    expect(jstDate(new Date("2026-12-31T14:59:59Z"))).toBe("2026-12-31")
    expect(jstDate(new Date("2026-12-31T15:00:00Z"))).toBe("2027-01-01")
  })
  it("開いたまま月をまたいでも更新し、アンマウントでタイマーを解除", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-31T14:59:59Z"))
    const { result, unmount } = renderHook(useJstDate)
    expect(result.current).toBe("2026-12-31")
    act(() => vi.advanceTimersByTime(30_000))
    expect(result.current).toBe("2027-01-01")
    unmount(); expect(vi.getTimerCount()).toBe(0)
  })
  it("休止からのフォーカス・表示復帰でも更新", () => {
    vi.useFakeTimers(); vi.setSystemTime(new Date("2026-12-31T14:59:59Z"))
    const { result, unmount } = renderHook(useJstDate)
    vi.setSystemTime(new Date("2027-01-01T16:00:00Z"))
    act(() => window.dispatchEvent(new Event("focus")))
    expect(result.current).toBe("2027-01-02")
    vi.setSystemTime(new Date("2027-01-02T16:00:00Z"))
    act(() => document.dispatchEvent(new Event("visibilitychange")))
    expect(result.current).toBe("2027-01-03")
    unmount()
  })
})
