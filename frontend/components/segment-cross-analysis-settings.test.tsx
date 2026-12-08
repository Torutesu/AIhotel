import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

import { cumulativeDaily, defaultAnalysisPreference, pickRows, SegmentCrossAnalysisSettings } from "./segment-cross-analysis-settings"
import type { SegmentCross } from "@/lib/api"

const segmentCross = vi.fn()
const analysisPreference = vi.fn()
const saveAnalysisPreference = vi.fn()
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ hotelId: "h1" }) }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  api: {
    segmentCross: (...a: unknown[]) => segmentCross(...a),
    analysisPreference: (...a: unknown[]) => analysisPreference(...a),
    saveAnalysisPreference: (...a: unknown[]) => saveAnalysisPreference(...a),
  },
}))

const result = (key: string): SegmentCross => ({
  key: "channel",
  from: "2026-12-01",
  to: "2026-12-02",
  scope: "total",
  cancelled: false,
  includeRoomType: false,
  reservations: 3,
  rows: [
    { key, roomType: null, roomNights: 10, guestNights: 20, revenue: 200000, adr: 20000, reservations: 4, share: 100 },
  ],
  daily: [],
  totalRoomNights: 10,
})

describe("pickRows / cumulativeDaily", () => {
  const rows = Array.from({ length: 12 }, (_, i) => ({ key: `c${i}` }))
  it("主要は上位10区分、カスタムは選んだ区分だけ", () => {
    expect(pickRows(rows, "全体", [])).toHaveLength(12)
    expect(pickRows(rows, "主要チャネルまで", [])).toHaveLength(10)
    expect(pickRows(rows, "カスタム選択", ["c3"]).map((r) => r.key)).toEqual(["c3"])
  })
  it("日別は期間の初日からの累計", () => {
    expect(
      cumulativeDaily(
        [
          { date: "2026-12-01", values: { a: 2 } },
          { date: "2026-12-02", values: { a: 1, b: 3 } },
        ],
        ["a", "b"],
      ),
    ).toEqual([
      { date: "12/01", a: 2, b: 0 },
      { date: "12/02", a: 3, b: 3 },
    ])
  })
})

describe("SegmentCrossAnalysisSettings", () => {
  beforeEach(() => {
    segmentCross.mockReset().mockImplementation((_h: string, q: { key: string; cancelled?: boolean }) =>
      Promise.resolve(result(q.cancelled ? "取消チャネル" : `${q.key}の区分`)),
    )
    analysisPreference.mockReset().mockResolvedValue({ hotelId: "h1", analysis: null })
    saveAnalysisPreference.mockReset().mockResolvedValue({ hotelId: "h1", analysis: null })
  })

  it("分析ごとに予約明細から集計した表を出し、キャンセル分析は取消だけを数える", async () => {
    render(<SegmentCrossAnalysisSettings />)
    expect(await screen.findByText("region の区分".replace(" ", ""))).toBeInTheDocument()
    expect(screen.getByText("取消チャネル")).toBeInTheDocument()
    expect(segmentCross).toHaveBeenCalledWith("h1", expect.objectContaining({ key: "segment", scope: "total", cancelled: undefined }))
    expect(segmentCross).toHaveBeenCalledWith("h1", expect.objectContaining({ key: "channel", cancelled: true }))
  })

  it("基本分析に設定すると、設定を本人の分として保存する", async () => {
    render(<SegmentCrossAnalysisSettings />)
    await screen.findByText("取消チャネル")
    fireEvent.click(screen.getByRole("button", { name: /基本分析に設定する/ }))
    await waitFor(() => expect(saveAnalysisPreference).toHaveBeenCalledWith("h1", expect.objectContaining(defaultAnalysisPreference())))
  })
})
