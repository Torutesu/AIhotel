import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

import { DailyRoomDataImportSection } from "@/components/settings/daily-room-data-import-section"

const mocks = vi.hoisted(() => ({ importDailyRoomData: vi.fn(), role: "MANAGER" as string, hotelId: "hotel-a" }))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { importDailyRoomData: mocks.importDailyRoomData } }
})

vi.mock("@/components/auth-provider", () => ({
  useAuth: () => ({ hotelId: mocks.hotelId, user: { role: mocks.role } }),
}))

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

function selectFile(content: string) {
  const file = new File([content], "部屋タイプ別実績.csv", { type: "text/csv" })
  fireEvent.change(screen.getByLabelText("部屋タイプ別の実績の取り込みの CSV ファイル"), { target: { files: [file] } })
}

describe("DailyRoomDataImportSection（R-4-4）", () => {
  beforeEach(() => {
    mocks.role = "MANAGER"
    mocks.importDailyRoomData.mockReset()
    mocks.hotelId = "hotel-a"
  })

  it("まず dryRun で確認し、任意列の省略と null を保って送る", async () => {
    mocks.importDailyRoomData.mockResolvedValue({
      dryRun: true, total: 1, roomTypes: 1, created: 1, updated: 0, startDate: "2026-09-01", endDate: "2026-09-01",
    })
    render(<DailyRoomDataImportSection />)
    selectFile("日付,部屋タイプコード,料金ランク,販売室数\n2026-09-01,STD,,30\n")

    await waitFor(() => expect(screen.getByText(/新規 1行/)).toBeTruthy())
    expect(mocks.importDailyRoomData).toHaveBeenLastCalledWith(
      "hotel-a",
      [{ date: "2026-09-01", roomTypeCode: "STD", priceRank: null, soldRooms: 30 }],
      true,
    )

    fireEvent.click(screen.getByRole("button", { name: /取り込む/ }))
    await waitFor(() => expect(mocks.importDailyRoomData).toHaveBeenCalledTimes(2))
    expect(mocks.importDailyRoomData.mock.calls[1][2]).toBe(false)
  })

  it("ホテルを切り替えると確認画面を出さず、別ホテルへは取り込めない", async () => {
    mocks.importDailyRoomData.mockResolvedValue({
      dryRun: true, total: 1, roomTypes: 1, created: 1, updated: 0, startDate: "2026-09-01", endDate: "2026-09-01",
    })
    const { rerender } = render(<DailyRoomDataImportSection />)
    selectFile("日付,部屋タイプコード,販売室数\n2026-09-01,STD,30\n")
    await waitFor(() => expect(screen.getByRole("button", { name: /取り込む/ })).toBeTruthy())

    mocks.hotelId = "hotel-b"
    rerender(<DailyRoomDataImportSection />)
    expect(screen.queryByRole("button", { name: /取り込む/ })).toBeNull()
    expect(mocks.importDailyRoomData).toHaveBeenCalledTimes(1)

    mocks.hotelId = "hotel-a"
    rerender(<DailyRoomDataImportSection />)
    expect(screen.queryByRole("button", { name: /取り込む/ })).toBeNull()
    expect(mocks.importDailyRoomData).toHaveBeenCalledTimes(1)
  })

  it("形式の誤りはサーバーに送らずに表示する", async () => {
    render(<DailyRoomDataImportSection />)
    selectFile("日付,部屋タイプコード\n2026-09-01,STD\n")
    await waitFor(() => expect(screen.getByText(/2行目: 料金ランク・人数別料金/)).toBeTruthy())
    expect(mocks.importDailyRoomData).not.toHaveBeenCalled()
  })

  it("オペレーターには取り込みの操作を出さない", () => {
    mocks.role = "OPERATOR"
    render(<DailyRoomDataImportSection />)
    expect(screen.queryByRole("button", { name: /CSV を選択/ })).toBeNull()
    expect(screen.getByText(/マネージャー以上/)).toBeTruthy()
  })
})
