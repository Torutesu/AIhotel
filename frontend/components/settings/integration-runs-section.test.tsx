import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"

import { IntegrationRunsSection } from "@/components/settings/integration-runs-section"
import type { IntegrationRunsView } from "@/lib/api"

// 受信の記録（#141・#144）の設定画面

const mocks = vi.hoisted(() => ({ integrationRuns: vi.fn() }))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { integrationRuns: mocks.integrationRuns } }
})
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ hotelId: "hotel-1" }) }))

const view = (patch: Partial<IntegrationRunsView> = {}): IntegrationRunsView => ({
  lastReceivedAt: "2026-12-08T18:00:00.000Z",
  lastReceivedByKind: { reservations: "2026-12-08T18:00:00.000Z", otb: null, "daily-data": null },
  lastReport: null,
  staleHours: 30,
  stale: false,
  hasActiveKey: true,
  runs: [],
  ...patch,
})

describe("IntegrationRunsSection", () => {
  beforeEach(() => mocks.integrationRuns.mockReset())

  it("連携キー失効後もTLの取得と受信を別々に表示する", async () => {
    mocks.integrationRuns.mockResolvedValue(view({ hasActiveKey: false, latestTl: {
      receiptId: "receipt-1", capturedAt: "2026-12-11T09:03:04Z", receivedAt: "2026-12-11T09:10:00Z",
      rateGroupCode: "GVD", stayFrom: "2026-12-16", stayTo: "2026-12-17",
    } }))
    render(<IntegrationRunsSection />)
    expect(await screen.findByText("receipt-1")).toBeTruthy()
    expect(screen.getByText(/取得 .*18:03:04.*受信 .*18:10:00/)).toBeTruthy()
    expect(screen.getByText(/GVD.*2026-12-16〜2026-12-17/)).toBeTruthy()
  })

  it("届いていなければ警告を出し、記録の結果と内容を並べる", async () => {
    mocks.integrationRuns.mockResolvedValue(
      view({
        stale: true,
        lastReport: { status: "ABORTED", at: "2026-12-09T18:00:00.000Z", message: "夜間バッチ未完了" },
        runs: [
          {
            id: "r1",
            kind: "otb",
            status: "FAILED",
            dryRun: false,
            rowCount: 3,
            httpStatus: 400,
            message: "バリデーションエラー",
            startedAt: null,
            finishedAt: null,
            clientIp: null,
            createdAt: "2026-12-09T18:00:00.000Z",
            integrationKeyName: "取得PC",
          },
        ],
      }),
    )
    render(<IntegrationRunsSection />)
    expect((await screen.findByRole("alert")).textContent).toContain("30時間以上、データが届いていません")
    expect(screen.getByText("夜間バッチ未完了")).toBeTruthy()
    expect(screen.getByText("バリデーションエラー")).toBeTruthy()
    expect(screen.getByText("失敗")).toBeTruthy()
    expect(screen.getAllByText("まだ届いていません")).toHaveLength(2)
  })

  it("競合価格・過去の予約積上・OTA 販促の記録も種類名で出す", async () => {
    const run = (id: string, kind: "competitor-prices" | "booking-curve" | "ota-promotions") => ({
      id,
      kind,
      status: "SUCCEEDED" as const,
      dryRun: false,
      rowCount: 1,
      httpStatus: 200,
      message: null,
      startedAt: null,
      finishedAt: null,
      clientIp: null,
      createdAt: "2026-12-09T18:00:00.000Z",
      integrationKeyName: "取得PC",
    })
    mocks.integrationRuns.mockResolvedValue(
      view({ runs: [run("a", "competitor-prices"), run("b", "booking-curve"), run("c", "ota-promotions")] }),
    )
    render(<IntegrationRunsSection />)
    expect(await screen.findByText("競合価格")).toBeTruthy()
    expect(screen.getByText("過去の予約積上")).toBeTruthy()
    expect(screen.getByText("OTA 販促")).toBeTruthy()
  })

  it("連携キーも記録も無ければ、その旨だけを出す", async () => {
    mocks.integrationRuns.mockResolvedValue(view({ hasActiveKey: false, lastReceivedAt: null }))
    render(<IntegrationRunsSection />)
    expect(await screen.findByText(/有効な連携キーが無く/)).toBeTruthy()
    expect(screen.queryByRole("alert")).toBeNull()
  })
})
