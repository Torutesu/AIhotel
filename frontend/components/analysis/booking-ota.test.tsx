import { describe, it, expect, vi } from "vitest"
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react"

import { BookingPeriodAnalysisSection } from "./booking-period-analysis-section"
import { GuestCountAnalysisSection } from "./guest-count-analysis-section"
import { OtaPromotionSection, accountsNeedingAttention, latestFetch, toPromotionInput } from "./ota-promotion-section"
import { mockOtaAccounts, mockOtaPromotions } from "@/lib/api/demo-ota"
import { buildPeriodData, LEAD_TIME_WINDOWS } from "@/lib/api/demo-reservations-sample"
import { mockBookingWindows, mockGuestCounts } from "@/lib/api/demo-reservations"

// 予約動向のリードタイム分析（PDF c分析03）・利用人数別（c分析02）と OTA販促状況（PDF c分析06）

const bookingWindows = vi.fn()
const guestCounts = vi.fn()
vi.mock("@/components/app-state-provider", () => ({ usePeriod: () => ({ periodMonth: "2026-10", setPeriodMonth: vi.fn() }) }))
const role = { current: "MANAGER" }
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ hotelId: "h1", user: { role: role.current } }) }))
const otaPromotions = vi.fn()
const otaAccounts = vi.fn()
const requestOtaRefresh = vi.fn()
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  api: {
    bookingWindows: (...a: unknown[]) => bookingWindows(...a),
    guestCounts: (...a: unknown[]) => guestCounts(...a),
    aiSummary: async () => null,
    otaPromotions: (...a: unknown[]) => otaPromotions(...a),
    otaAccounts: (...a: unknown[]) => otaAccounts(...a),
    requestOtaRefresh: (...a: unknown[]) => requestOtaRefresh(...a),
  },
}))

describe("リードタイム分析（予約明細の実データ — D-13）", () => {
  it("予約と CXL の表を指示の項目で出す", async () => {
    bookingWindows.mockResolvedValue(mockBookingWindows(2026, 10))
    render(<BookingPeriodAnalysisSection targetPeriod="2026-10" />)
    const booking = await screen.findByTestId("lead-time-booking-table")
    expect(bookingWindows).toHaveBeenCalledWith("h1", 2026, 10)
    // 月のキャンセル率とノーショー率（A-08）
    const summary = screen.getByTestId("cancel-no-show-summary")
    expect(summary.textContent).toContain("月のキャンセル率7.0%")
    expect(summary.textContent).toContain("ノーショー率1.0%（11 / 到着予定 1,100室）")
    const rows = within(booking).getAllByRole("row").slice(1)
    expect(rows.map((r) => within(r).getAllByRole("cell")[0].textContent)).toEqual([...LEAD_TIME_WINDOWS])
    const headers = within(booking).getAllByRole("columnheader").map((h) => h.textContent)
    expect(headers.slice(1)).toEqual(["販売室数", "稼働率", "ADR", "客単価", "室料売上", "売上構成比", "CXL率", "DOR", "平均宿泊数", "前年同月比"])
    const cancel = screen.getByTestId("lead-time-cancel-table")
    expect(within(cancel).getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "期間",
      "室数",
      "CXL率",
      "ADR",
      "客単価",
      "CXL室料",
      "構成比",
      "DOR",
      "平均宿泊数",
      "前年同月比",
    ])
  })

  it("予約明細が無い月は取り込みを案内する", async () => {
    bookingWindows.mockResolvedValue({ bookings: [], cancels: [], reservations: 0 })
    render(<BookingPeriodAnalysisSection targetPeriod="2026-10" />)
    expect(await screen.findByTestId("no-reservations")).toBeTruthy()
  })

  it("構成比は合わせて100%前後になる（デモのサンプル）", () => {
    const { bookingWindowData, cancelData, guestCountData } = buildPeriodData("2026-10")
    const sum = (list: number[]) => list.reduce((a, b) => a + b, 0)
    expect(sum(bookingWindowData.map((r) => r.revenueShare))).toBeCloseTo(100, 0)
    expect(sum(cancelData.map((r) => r.share))).toBeCloseTo(100, 0)
    expect(sum(guestCountData.map((r) => r.roomsShare))).toBeCloseTo(100, 0)
  })
})

describe("利用人数別（予約明細の実データ — D-13）", () => {
  it("区分の表を出し、積み上がりが実データならサンプルの注記を出さない", async () => {
    guestCounts.mockResolvedValue(mockGuestCounts(2026, 10))
    render(<GuestCountAnalysisSection targetPeriod="2026-10" />)
    const table = await screen.findByTestId("guest-count-composition-table")
    expect(guestCounts).toHaveBeenCalledWith("h1", 2026, 10)
    expect(within(table).getAllByRole("row").length).toBeGreaterThan(1)
    expect(screen.queryByText(/サンプル/)).toBeNull()
  })
})

describe("OTA販促状況（取り込んだ販促と OTA ごとの取得状況）", () => {
  it("販促内容一覧を OTA販促データ更新 より先に出し、処理期限を過ぎた販促に色を付ける", async () => {
    otaPromotions.mockResolvedValue(mockOtaPromotions(new Date(2026, 9, 20)))
    otaAccounts.mockResolvedValue(mockOtaAccounts(new Date(2026, 9, 20)))
    render(<OtaPromotionSection />)
    const table = await screen.findByTestId("ota-promotion-table")
    expect(otaPromotions).toHaveBeenCalledWith("h1")
    const list = screen.getByText("販促内容一覧")
    const update = screen.getByText("OTA販促データ更新")
    expect(list.compareDocumentPosition(update) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    const headers = within(table).getAllByRole("columnheader").map((h) => h.textContent).filter(Boolean)
    expect(headers).toEqual(["実績", "販促名", "チャネル", "内容", "処理期限", "実施期間", "予約対象期間", "参加状況", "前年実績", "販売室数", "販売額", "消費数", "実費用"])
    expect(table.querySelectorAll("[data-closed]").length).toBeGreaterThan(0)
    expect(screen.getByText(/毎週火曜日にデータを更新します/)).toBeTruthy()
    expect(screen.getByText("一休.comのデータが取得できませんでした。パスワードの更新が必要です。")).toBeTruthy()
    expect(screen.queryByText(/サンプル/)).toBeNull()
  })

  it("更新ボタンで取得 PC に取り直しを頼む。オペレーターには出さない", async () => {
    otaPromotions.mockResolvedValue([])
    otaAccounts.mockResolvedValue(mockOtaAccounts(new Date(2026, 9, 20)))
    requestOtaRefresh.mockResolvedValue({})
    render(<OtaPromotionSection />)
    expect(await screen.findByTestId("ota-promotion-empty")).toBeTruthy()
    fireEvent.click(screen.getByRole("button", { name: "一休.comの販促データを更新" }))
    await waitFor(() => expect(requestOtaRefresh).toHaveBeenCalledWith("ota-3", "h1"))
  })

  it("オペレーターには登録・更新のボタンを出さない", async () => {
    role.current = "OPERATOR"
    otaPromotions.mockResolvedValue([])
    otaAccounts.mockResolvedValue([])
    render(<OtaPromotionSection />)
    expect(await screen.findByTestId("ota-account-empty")).toBeTruthy()
    expect(screen.queryByRole("button", { name: "販促を登録" })).toBeNull()
    role.current = "MANAGER"
  })

  it("確認が要るアカウントと最後の取得、入力の検証", () => {
    const accounts = mockOtaAccounts(new Date(2026, 9, 20))
    expect(accountsNeedingAttention(accounts).map((a) => a.channel)).toEqual(["楽天トラベル", "じゃらん", "一休.com"])
    expect(latestFetch(accounts)).toBe(accounts[0].lastFetchedAt)
    const form = { name: "冬SALE", channel: "楽天トラベル", description: "", deadline: "", startDate: "2026-12-01", endDate: "2026-12-10", stayStartDate: "", stayEndDate: "", participation: "JOINED" as const, soldRooms: "1,200", sales: "", redeemed: "", cost: "" }
    expect(toPromotionInput(form).input).toMatchObject({ soldRooms: 1200, sales: null, stayStartDate: null })
    expect(toPromotionInput({ ...form, endDate: "2026-11-30" }).error).toBe("実施期間の終わりは初め以降にしてください")
    expect(toPromotionInput({ ...form, stayStartDate: "2026-12-01" }).error).toBe("予約対象期間は初めと終わりの両方を入力してください")
    expect(toPromotionInput({ ...form, cost: "-1" }).error).toBe("実費用は0以上の整数で入力してください")
  })
})
