import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

import { OtaChannelDataImportSection } from "@/components/settings/ota-channel-data-import-section"

const mocks = vi.hoisted(() => ({ importOtaChannelData: vi.fn(), role: "MANAGER" as string }))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { importOtaChannelData: mocks.importOtaChannelData } }
})

vi.mock("@/components/auth-provider", () => ({
  useAuth: () => ({ hotelId: "hotel-a", hotel: { totalRooms: 100 }, user: { role: mocks.role } }),
}))

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

function selectFile(content: string) {
  const file = new File([content], "channels.csv", { type: "text/csv" })
  fireEvent.change(screen.getByLabelText("チャネル別の実績の取り込みの CSV ファイル"), { target: { files: [file] } })
}

describe("OtaChannelDataImportSection（R-4-4）", () => {
  beforeEach(() => {
    mocks.role = "MANAGER"
    mocks.importOtaChannelData.mockReset()
  })

  it("まず dryRun で確認し、件数を見せてから取り込む", async () => {
    mocks.importOtaChannelData.mockResolvedValue({
      dryRun: true, total: 1, created: 1, updated: 0, startDate: "2026-09-01", endDate: "2026-09-01",
    })
    render(<OtaChannelDataImportSection />)
    selectFile("日付,チャネル,販売室数,室料売上,販促\n2026-09-01,RAKUTEN,30,600000,1\n")

    await waitFor(() => expect(screen.getByText(/新規 1行/)).toBeTruthy())
    expect(mocks.importOtaChannelData).toHaveBeenLastCalledWith(
      "hotel-a",
      [{ date: "2026-09-01", channel: "RAKUTEN", roomsSold: 30, revenue: 600000, campaignFlag: true }],
      true
    )

    fireEvent.click(screen.getByRole("button", { name: /取り込む/ }))
    await waitFor(() => expect(mocks.importOtaChannelData).toHaveBeenCalledTimes(2))
    expect(mocks.importOtaChannelData.mock.calls[1][2]).toBe(false)
  })

  it("形式の誤りはサーバーに送らずに表示する", async () => {
    render(<OtaChannelDataImportSection />)
    selectFile("日付,チャネル,販売室数\n2026-09-01,RAKUTEN\n")
    await waitFor(() => expect(screen.getByText(/2行目: 販売室数・室料売上・販促のどれか1つは入力してください/)).toBeTruthy())
    expect(mocks.importOtaChannelData).not.toHaveBeenCalled()
  })

  it("オペレーターには取り込みの操作を出さない", () => {
    mocks.role = "OPERATOR"
    render(<OtaChannelDataImportSection />)
    expect(screen.queryByRole("button", { name: /CSV を選択/ })).toBeNull()
    expect(screen.getByText(/マネージャー以上/)).toBeTruthy()
  })
})
