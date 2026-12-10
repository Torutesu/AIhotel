import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, within } from "@testing-library/react"

import { ChannelGrowthCard } from "./channel-growth-card"
import { ApiClientError, type ChannelGrowthResponse } from "@/lib/api"

// 伸び率の高いサイト上位3件（GET /dashboard/channel-growth）

const channelGrowth = vi.fn()
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  api: { channelGrowth: (...a: unknown[]) => channelGrowth(...a) },
}))

const row = (channel: string, roomNights: number, previousRoomNights: number, growthRate: number | null) => ({ channel, name: channel, roomNights, previousRoomNights, revenue: roomNights * 10000, growthRate })
const response = (over: Partial<ChannelGrowthResponse> = {}): ChannelGrowthResponse => ({
  current: { from: "2026-12-04", to: "2026-12-10" },
  previous: { from: "2026-11-27", to: "2026-12-03" },
  days: 7,
  top: [row("楽天", 8, 4, 1), row("じゃらん", 12, 10, 0.2), row("公式", 3, 5, -0.4)],
  channels: [row("じゃらん", 12, 10, 0.2), row("楽天", 8, 4, 1), row("Booking", 6, 0, null), row("公式", 3, 5, -0.4)],
  totals: { roomNights: 29, previousRoomNights: 19 },
  hasReservations: true,
  ...over,
})

describe("ChannelGrowthCard", () => {
  beforeEach(() => channelGrowth.mockReset())

  it("上位3件を伸び率つきで出し、すべてのサイトと14日に切り替えられる", async () => {
    channelGrowth.mockResolvedValue(response())
    render(<ChannelGrowthCard hotelId="h1" />)
    const card = await screen.findByTestId("channel-growth-card")
    expect(await within(card).findByText("+100.0%")).toBeTruthy()
    expect(within(card).getByText("-40.0%")).toBeTruthy()
    expect(within(card).getByText(/12\/4〜12\/10/)).toBeTruthy()
    expect(within(card).queryByText("Booking")).toBeNull()
    fireEvent.click(within(card).getByText("すべてのサイト（4）を見る"))
    expect(within(card).getByText("Booking")).toBeTruthy()
    expect(within(card).getByText("新規")).toBeTruthy()
    fireEvent.click(within(card).getByRole("button", { name: "14日" }))
    expect(channelGrowth).toHaveBeenLastCalledWith("h1", 14)
  })

  it("予約明細が無いときは、届くと出ることを伝える", async () => {
    channelGrowth.mockResolvedValue(response({ hasReservations: false, top: [], channels: [], totals: { roomNights: 0, previousRoomNights: 0 } }))
    render(<ChannelGrowthCard hotelId="h1" />)
    expect(await screen.findByText(/予約明細がまだ届いていません/)).toBeTruthy()
  })

  it("失敗したらエラーと再試行を出す", async () => {
    channelGrowth.mockRejectedValueOnce(new ApiClientError(500, "取得できませんでした")).mockResolvedValueOnce(response())
    render(<ChannelGrowthCard hotelId="h1" />)
    expect((await screen.findByRole("alert")).textContent).toContain("取得できませんでした")
    fireEvent.click(screen.getByText("再試行"))
    expect(await screen.findByText("+100.0%")).toBeTruthy()
  })
})
