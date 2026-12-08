import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

import { DayClassSection, autoDayClassOf } from "@/components/settings/day-class-section"
import { calendarDayLabels } from "@/components/pricing/pricing-constants"
import { parseDateStr } from "@/lib/date"

// 休前日・休日の指定（設定タブ）と、料金カレンダーの曜日欄の表示

const mocks = vi.hoisted(() => ({
  dayClasses: vi.fn(),
  setDayClass: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
  auth: { hotelId: "hotel-1", user: { role: "MANAGER" }, hotel: null as unknown },
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { dayClasses: mocks.dayClasses, setDayClass: mocks.setDayClass } }
})
vi.mock("@/components/auth-provider", () => ({ useAuth: () => mocks.auth }))
vi.mock("@/lib/date", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/date")>()
  return { ...actual, todayJstStr: () => "2026-06-05" }
})
vi.mock("sonner", () => ({ toast: mocks.toast }))

const FRI_SAT = (dow: number) => dow === 5 || dow === 6

describe("autoDayClassOf", () => {
  it("祝日 > 祝前日・特日 > 週末 > 平日。翌日の指定で祝前日が付いたり外れたりする", () => {
    expect(autoDayClassOf(parseDateStr("2026-07-20"), FRI_SAT)).toEqual({ label: "海の日", tone: "holiday" })
    expect(autoDayClassOf(parseDateStr("2026-07-19"), FRI_SAT)).toEqual({ label: "祝前日", tone: "special" })
    expect(autoDayClassOf(parseDateStr("2026-07-19"), FRI_SAT, "WEEKDAY")).toEqual({ label: "平日", tone: "weekday" })
    expect(autoDayClassOf(parseDateStr("2026-06-12"), FRI_SAT)).toEqual({ label: "週末", tone: "weekend" })
    expect(autoDayClassOf(parseDateStr("2026-06-09"), FRI_SAT, "HOLIDAY")).toEqual({ label: "祝前日", tone: "special" })
  })
})

describe("calendarDayLabels", () => {
  it("API の特日を使い、休日・平日の指定で祝日と週末の色を変える", () => {
    const date = parseDateStr("2026-07-20")
    expect(calendarDayLabels(date, { specialDay: "海の日", dayClass: null })).toEqual({ holiday: "海の日", special: null, weekendOff: false })
    expect(calendarDayLabels(date, { specialDay: null, dayClass: "WEEKDAY" })).toEqual({ holiday: null, special: null, weekendOff: true })
    expect(calendarDayLabels(parseDateStr("2026-06-10"), { specialDay: "休日（指定）", dayClass: "HOLIDAY" })).toEqual({
      holiday: "休日（指定）",
      special: null,
      weekendOff: true,
    })
    expect(calendarDayLabels(parseDateStr("2026-06-10"), { specialDay: "休前日（指定）", dayClass: "HOLIDAY_EVE" }).special).toBe("休前日（指定）")
    // API が返さない（デモ）ときは画面で判定する
    expect(calendarDayLabels(parseDateStr("2026-07-19"), {}).special).toBe("祝前日")
  })
})

describe("DayClassSection", () => {
  beforeEach(() => {
    mocks.dayClasses.mockReset()
    mocks.setDayClass.mockReset()
    mocks.toast.success.mockReset()
    mocks.auth.user = { role: "MANAGER" }
  })

  it("今月のカレンダーを出し、日付ごとに区分を指定・解除できる（理由も付く）", async () => {
    mocks.dayClasses.mockResolvedValue([
      { id: "o1", hotelId: "hotel-1", date: "2026-06-12", dayClass: "WEEKDAY", note: null, updatedAt: "" },
    ])
    mocks.setDayClass.mockImplementation(async (_h: string, date: string, dayClass: string | null, note: string | null) =>
      dayClass ? { id: `id-${date}`, hotelId: "hotel-1", date, dayClass, note, updatedAt: "" } : { date, dayClass: null },
    )
    render(<DayClassSection />)

    await waitFor(() => expect(mocks.dayClasses).toHaveBeenCalledWith("hotel-1", "2026-06-01", "2026-07-01"))
    const june12 = (await screen.findByLabelText("6月12日の区分")) as HTMLSelectElement
    expect(june12.value).toBe("WEEKDAY")

    fireEvent.change(screen.getByLabelText("理由（任意。次に指定する日に付きます）"), { target: { value: "地元の祭り" } })
    fireEvent.change(screen.getByLabelText("6月10日の区分"), { target: { value: "HOLIDAY_EVE" } })
    await waitFor(() => expect(mocks.setDayClass).toHaveBeenCalledWith("hotel-1", "2026-06-10", "HOLIDAY_EVE", "地元の祭り"))
    await waitFor(() => expect((screen.getByLabelText("6月10日の区分") as HTMLSelectElement).value).toBe("HOLIDAY_EVE"))
    expect(screen.getByText("6/10: 休前日（地元の祭り）")).toBeTruthy()

    fireEvent.change(june12, { target: { value: "" } })
    await waitFor(() => expect(mocks.setDayClass).toHaveBeenCalledWith("hotel-1", "2026-06-12", null, null))
    await waitFor(() => expect((screen.getByLabelText("6月12日の区分") as HTMLSelectElement).value).toBe(""))
  })

  it("月を移ると、その月の指定を読む", async () => {
    mocks.dayClasses.mockResolvedValue([])
    render(<DayClassSection />)
    await waitFor(() => expect(mocks.dayClasses).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole("button", { name: "次の月" }))
    await waitFor(() => expect(mocks.dayClasses).toHaveBeenLastCalledWith("hotel-1", "2026-07-01", "2026-08-01"))
  })

  it("月末の日は翌月1日の指定を反映する（翌月1日は一覧に出さない）", async () => {
    mocks.dayClasses.mockResolvedValue([{ id: "o2", hotelId: "hotel-1", date: "2026-07-01", dayClass: "HOLIDAY", note: null, updatedAt: "" }])
    render(<DayClassSection />)
    await screen.findByText("祝前日")
    expect(screen.queryByLabelText("この月の指定")).toBeNull()
  })

  it("保存中に月を切り替えたら、保存した日を切り替え先の月の一覧に足さない", async () => {
    mocks.dayClasses.mockResolvedValue([])
    let resolve: (v: unknown) => void = () => {}
    mocks.setDayClass.mockImplementation(() => new Promise((r) => (resolve = r)))
    render(<DayClassSection />)
    fireEvent.change(await screen.findByLabelText("6月10日の区分"), { target: { value: "HOLIDAY_EVE" } })
    fireEvent.click(screen.getByRole("button", { name: "次の月" }))
    await screen.findByLabelText("7月10日の区分")
    resolve({ id: "o3", hotelId: "hotel-1", date: "2026-06-10", dayClass: "HOLIDAY_EVE", note: null, updatedAt: "" })
    await waitFor(() => expect(mocks.toast.success).toHaveBeenCalled())
    expect(screen.queryByText("6/10: 休前日")).toBeNull()
  })

  it("オペレーターは見るだけ（選択欄を出さない）", async () => {
    mocks.auth.user = { role: "OPERATOR" }
    mocks.dayClasses.mockResolvedValue([{ id: "o1", hotelId: "hotel-1", date: "2026-06-12", dayClass: "WEEKDAY", note: null, updatedAt: "" }])
    render(<DayClassSection />)
    await screen.findByText("平日（指定）")
    expect(screen.queryByLabelText("6月12日の区分")).toBeNull()
  })
})
