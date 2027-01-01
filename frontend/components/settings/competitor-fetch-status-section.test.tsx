import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen, waitFor } from "@testing-library/react"

import { CompetitorFetchStatusSection } from "@/components/settings/competitor-fetch-status-section"

const mocks = vi.hoisted(() => ({ competitorFetchStatus: vi.fn() }))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { competitorFetchStatus: mocks.competitorFetchStatus } }
})
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ hotelId: "hotel-a" }) }))

const recent = new Date(Date.now() - 3_600_000).toISOString()

describe("CompetitorFetchStatusSection（#9 段階C）", () => {
  beforeEach(() => { mocks.competitorFetchStatus.mockReset() })

  it("取得元ごとの状態を出し、連続失敗は理由も見せる", async () => {
    mocks.competitorFetchStatus.mockResolvedValue([
      {
        source: "rakuten",
        automated: true,
        competitorsWithUrl: 3,
        lastRun: { startedAt: recent, finishedAt: recent, status: "succeeded", observations: 270, errorMessage: null },
        lastSucceededAt: recent,
        consecutiveFailures: 0,
      },
      {
        source: "jalan",
        automated: true,
        competitorsWithUrl: 2,
        lastRun: { startedAt: recent, finishedAt: recent, status: "failed", observations: 0, errorMessage: "ページの構造が変わりました" },
        lastSucceededAt: null,
        consecutiveFailures: 2,
      },
      { source: "ikkyu", automated: false, competitorsWithUrl: 1, lastRun: null, lastSucceededAt: null, consecutiveFailures: 0 },
    ])
    render(<CompetitorFetchStatusSection />)

    await waitFor(() => expect(screen.getByText("楽天トラベル")).toBeTruthy())
    expect(mocks.competitorFetchStatus).toHaveBeenCalledWith("hotel-a")
    expect(screen.getByText("正常")).toBeTruthy()
    expect(screen.getByText("2回連続で失敗")).toBeTruthy()
    expect(screen.getByText("ページの構造が変わりました")).toBeTruthy()
    expect(screen.getByText("CSV で取り込み")).toBeTruthy()
  })

  it("取得に失敗したらエラーと再試行を出す", async () => {
    mocks.competitorFetchStatus.mockRejectedValue(new Error("network"))
    render(<CompetitorFetchStatusSection />)
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy())
  })
})

it("成功ステータスでも一部失敗と空の観測を正常と表示しない", async () => {
  mocks.competitorFetchStatus.mockResolvedValue(["jalan", "rakuten"].map((source, i) => ({
    source, automated: true, competitorsWithUrl: 2, lastSucceededAt: recent, consecutiveFailures: 0,
    lastRun: { startedAt: recent, finishedAt: recent, status: "succeeded", observations: i, errorMessage: i ? "一施設で失敗" : null },
  })))
  render(<CompetitorFetchStatusSection />)
  await screen.findByText("一部取得失敗")
  expect(screen.getByText("有効な観測なし")).toBeTruthy()
  expect(screen.queryByText("正常")).toBeNull()
})

it("サイト別の保存件数と全体の内訳を分離し、アクセス制限は明示する", async () => {
  mocks.competitorFetchStatus.mockResolvedValue(["unconfirmed", "skipped", "partial", "failed"].map((status, i) => ({
    source: ["jalan", "official", "jtb", "rakuten"][i], automated: true, competitorsWithUrl: 1,
    lastSucceededAt: null, consecutiveFailures: 0,
    lastRun: { startedAt: recent, finishedAt: recent, status, observations: i === 2 ? 7 : 0,
      errorMessage: i === 3 ? "BLOCKED: ホテル" : "全サイト合計（旧記録） ホテル：10日中7日取得。" },
  })))
  render(<CompetitorFetchStatusSection />)
  await screen.findByText("料金未確認")
  for (const label of ["確認見送り・休止", "一部取得", "アクセス制限", "このサイトで7件保存"]) {
    expect(screen.getByText(label)).toBeTruthy()
  }
  expect(screen.queryByText("正常")).toBeNull()
})
