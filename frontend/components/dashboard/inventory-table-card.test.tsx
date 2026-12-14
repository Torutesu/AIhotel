import { beforeEach, describe, it, expect, vi } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

import { InventoryTableCard } from "./inventory-table-card"
import { startOfTodayJst, toDateStr } from "@/lib/date"
import { mockInventory } from "@/lib/api/demo-inventory"

// 在庫表はダッシュボード下部（対象年月の数値）に置くため、対象年月を変えるとその月から表示する（2026-10-23 a01）

const inventory = vi.fn()
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ hotelId: "h1" }) }))
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  api: { inventory: (...args: unknown[]) => inventory(...args) },
}))

vi.mock("@/hooks/use-weekend", () => ({
  useWeekend: () => ({ weekendDays: [5, 6], isWeekendDow: (dow: number) => dow === 5 || dow === 6 }),
}))

describe("InventoryTableCard", () => {
  beforeEach(() => {
    inventory.mockReset()
    inventory.mockImplementation((_h: string, start: string, days: number, compareDays: number) =>
      Promise.resolve(mockInventory(40, start, days, compareDays)),
    )
  })

  it("予約明細から作った在庫表を API から取って、部屋タイプと団体種別を表示する", async () => {
    const now = startOfTodayJst()
    render(<InventoryTableCard year={now.getFullYear()} month={now.getMonth() + 1} />)
    expect(await screen.findByText("STD")).toBeInTheDocument()
    expect(inventory).toHaveBeenCalledWith("h1", toDateStr(now), 14, 7)
    fireEvent.click(screen.getByLabelText("団体をセグメント別に表示"))
    expect(screen.getByText("修学旅行")).toBeInTheDocument()
  })

  it("取得に失敗したら再試行を出す", async () => {
    inventory.mockRejectedValueOnce(new Error("x"))
    const now = startOfTodayJst()
    render(<InventoryTableCard year={now.getFullYear()} month={now.getMonth() + 1} />)
    expect(await screen.findByText("在庫表の取得に失敗しました")).toBeInTheDocument()
    fireEvent.click(screen.getByRole("button", { name: "再試行" }))
    await waitFor(() => expect(screen.getByText("STD")).toBeInTheDocument())
  })

  it("対象年月を変えるとその月の1日から（今月は今日から）表示し直し、手で動かした日もそのとき合わせる", () => {
    const now = startOfTodayJst()
    const next = new Date(now.getFullYear(), now.getMonth() + 1, 1)
    const start = () => (screen.getByLabelText("対象日") as HTMLInputElement).value

    const { rerender } = render(<InventoryTableCard year={now.getFullYear()} month={now.getMonth() + 1} />)
    expect(start()).toBe(toDateStr(now))

    rerender(<InventoryTableCard year={next.getFullYear()} month={next.getMonth() + 1} />)
    expect(start()).toBe(toDateStr(next))

    // 手で14日進めても、対象年月を戻せば今日からに戻る
    fireEvent.click(screen.getByRole("button", { name: "次の14日" }))
    expect(start()).not.toBe(toDateStr(next))
    rerender(<InventoryTableCard year={now.getFullYear()} month={now.getMonth() + 1} />)
    expect(start()).toBe(toDateStr(now))
  })
})
