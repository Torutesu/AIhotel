import { describe, it, expect } from "vitest"

import { buildDayPaceRows, buildFigureRows, buildMonthPaceRows, buildVarianceRows, differenceOf, summarizeFigures, summarizeVariance, yearOverYearOf } from "./performance-variance"
import type { BookingCurve, DailyPerformanceDay, DayMetrics } from "@/lib/api"

// 日別パフォーマンスの差異（実績 − 予算・AI、前年比）と日のグラフ（2026-10）

const m = (soldRooms: number, adr: number, totalRooms = 100): DayMetrics => ({
  soldRooms,
  occupancy: soldRooms / totalRooms,
  adr,
  revPar: (soldRooms * adr) / totalRooms,
  revenue: soldRooms * adr,
})

describe("differenceOf / yearOverYearOf", () => {
  it("差異は 実績 − 相手（稼働率は 0〜1 の差、それ以外は円）", () => {
    const d = differenceOf(m(80, 12000), m(70, 11000))
    expect(d.occupancy).toBeCloseTo(0.1)
    expect(d.adr).toBe(1000)
    expect(d.revenue).toBe(80 * 12000 - 70 * 11000)
    expect(differenceOf(null, m(70, 11000)).revenue).toBeNull()
  })
  it("前年比は稼働率が pt 差、ほかは伸び率", () => {
    const y = yearOverYearOf(m(80, 12000), m(64, 10000))
    expect(y.occupancy).toBeCloseTo(0.16)
    expect(y.adr).toBeCloseTo(0.2)
    expect(y.revenue).toBeCloseTo((80 * 12000) / (64 * 10000) - 1)
  })
})

describe("buildVarianceRows / summarizeVariance", () => {
  const days: DailyPerformanceDay[] = [
    { date: "2026-10-01", actual: m(80, 12000), onHand: null, budget: m(70, 10000), ai: m(75, 11000), lastYearDate: "2025-10-02", lastYear: m(60, 10000) },
    { date: "2026-10-02", actual: m(60, 10000), onHand: null, budget: m(70, 10000), ai: null, lastYearDate: "2025-10-03", lastYear: null },
    { date: "2026-10-03", actual: null, onHand: { soldRooms: 30, occupancy: 0.3, adr: null, revPar: null, revenue: null }, budget: m(70, 10000), ai: m(75, 11000), lastYearDate: "2025-10-04", lastYear: m(60, 10000) },
  ]

  it("結果の出ていない日は差異を出さない", () => {
    const rows = buildVarianceRows(days)
    expect(rows[0]).toMatchObject({ day: 1, dow: 4, hasActual: true })
    expect(rows[0].budget.adr).toBe(2000)
    expect(rows[1].ai.revenue).toBeNull()
    expect(rows[2]).toMatchObject({ hasActual: false })
    expect(rows[2].budget.revenue).toBeNull()
  })

  it("月計は結果の出た日だけ、相手のある日どうしで足し上げてから差を取る", () => {
    const s = summarizeVariance(days, 100)
    expect(s.days).toBe(2)
    expect(s.actual).toMatchObject({ soldRooms: 140, revenue: 80 * 12000 + 60 * 10000 })
    expect(s.actual?.occupancy).toBeCloseTo(0.7)
    // 予算: 2日とも → 実績 1,560,000 − 予算 1,400,000
    expect(s.budget.revenue).toBe(160000)
    // AI: 1日目だけ → 960,000 − 825,000
    expect(s.ai.revenue).toBe(135000)
    // 前年: 1日目だけ → 960,000 / 600,000 − 1
    expect(s.yoy.revenue).toBeCloseTo(0.6)
  })

  it("予算が未登録の月は予算差異の月計を出さない（実績そのものを差異にしない）", () => {
    const empty: DayMetrics = { soldRooms: null, occupancy: null, adr: null, revPar: null, revenue: null }
    const s = summarizeVariance(days.map((d) => ({ ...d, budget: empty })), 100)
    expect(s.budget).toEqual({ occupancy: null, adr: null, revPar: null, revenue: null })
    expect(s.actual?.soldRooms).toBe(140)
  })

  it("相手の値が一部の項目だけ欠けていれば、その項目の月計だけ出さない", () => {
    const s = summarizeVariance(
      [
        { ...days[0], budget: { ...m(70, 10000), revenue: null, adr: null, revPar: null } },
        { ...days[1], budget: m(70, 10000) },
      ],
      100,
    )
    expect(s.budget.occupancy).toBeCloseTo(0)
    expect(s.budget.revenue).toBeNull()
    expect(s.budget.adr).toBeNull()
  })

  it("稼働率・REV-Per は販売可能室数（故障・休館を除く — A-01）で割る", () => {
    const closed = days.map((d, i) => (i === 1 ? { ...d, availableRooms: 60 } : d))
    const s = summarizeVariance(closed, 100)
    // 100 + 60 室 → 140 ÷ 160
    expect(s.actual?.occupancy).toBeCloseTo(140 / 160)
    expect(s.actual?.revPar).toBeCloseTo((80 * 12000 + 60 * 10000) / 160)
    // 実数は 結果2日＋予約1日: (140 + 30) ÷ (100 + 60 + 100)
    expect(summarizeFigures(closed, 100).cells.occupancy.value).toBeCloseTo(170 / 260)
  })

  it("予算・AIの月計稼働率は販売停止を引かず客室数で割る", () => {
    const day: DailyPerformanceDay = {
      ...days[0],
      availableRooms: 60,
      actual: m(30, 12_000),
      budget: m(40, 10_000),
      ai: m(35, 11_000),
    }
    // 実績は 30/60 = 50%。予算 40%・AI 35% は客室数ベースのままなので差は +10pt / +15pt
    const s = summarizeVariance([day], 100)
    expect(s.budget.occupancy).toBeCloseTo(0.1)
    expect(s.ai.occupancy).toBeCloseTo(0.15)
    const figures = summarizeFigures([day], 100)
    expect(figures.cells.occupancy.budget).toBeCloseTo(0.4)
    expect(figures.cells.occupancy.ai).toBeCloseTo(0.35)
  })

  it("着地の稼働率は実績日だけ販売可能室数、AI予測日は客室数で割る", () => {
    const actualDay: DailyPerformanceDay = {
      ...days[0],
      availableRooms: 60,
      actual: m(30, 12_000),
      onHand: null,
      budget: m(30, 10_000),
      ai: m(20, 11_000),
      lastYear: null,
    }
    const futureDay: DailyPerformanceDay = {
      ...days[1],
      availableRooms: 40,
      actual: null,
      onHand: null,
      budget: m(30, 10_000),
      ai: m(40, 11_000),
      lastYear: null,
    }
    // 着地 70室 /（実績日60 + AI日100）= 43.75%。予算 60室 / 200 = 30%
    expect(summarizeFigures([actualDay, futureDay], 100).cells.occupancy.budgetDiff).toBeCloseTo(0.1375)
  })

  it("前年の月計稼働率は今年ではなく前年の販売可能室数で割る", () => {
    const lastYear = { ...m(60, 10_000), occupancy: 1, revPar: 10_000, availableRooms: 60 }
    const day: DailyPerformanceDay = {
      date: "2026-10-01",
      availableRooms: 100,
      actual: m(80, 12_000),
      onHand: null,
      budget: m(70, 10_000),
      ai: null,
      lastYearDate: "2025-10-02",
      lastYear,
    }
    // 今年 80/100 = 80%、前年 60/60 = 100%。今年の100室を前年にも使うと符号が逆転する
    expect(summarizeVariance([day], 100).yoy.occupancy).toBeCloseTo(-0.2)
    expect(summarizeFigures([day], 100).yoy.occupancy).toBeCloseTo(-0.2)
  })
})

describe("buildFigureRows / summarizeFigures（実数と想定値で見る）", () => {
  const days: DailyPerformanceDay[] = [
    { date: "2026-10-01", actual: m(80, 12000), onHand: null, budget: m(70, 10000), ai: m(75, 11000), lastYearDate: "2025-10-02", lastYear: m(60, 10000) },
    { date: "2026-10-02", actual: null, onHand: { soldRooms: 30, occupancy: 0.3, adr: null, revPar: null, revenue: null }, budget: m(70, 10000), ai: m(75, 11000), lastYearDate: "2025-10-03", lastYear: m(60, 10000) },
  ]

  it("実数は過去が実績・先の日が予約実数。予算差異は 結果（先の日は AI の想定）− 予算", () => {
    const rows = buildFigureRows(days)
    expect(rows[0]).toMatchObject({ hasActual: true, hasOnHand: false })
    expect(rows[0].cells.soldRooms).toEqual({ value: 80, ai: 75, budget: 70, budgetDiff: 10 })
    expect(rows[1]).toMatchObject({ hasActual: false, hasOnHand: true })
    expect(rows[1].cells.soldRooms).toEqual({ value: 30, ai: 75, budget: 70, budgetDiff: 5 })
    expect(rows[1].cells.adr.value).toBeNull()
    expect(rows[1].cells.adr.budgetDiff).toBe(1000)
    // 前年比は結果の出た日だけ
    expect(rows[1].yoy.revenue).toBeNull()
  })

  it("月計の実数は 実績＋予約、ADR・売上は結果の出た日だけ。予算差異は着地の見込み − 予算", () => {
    const s = summarizeFigures(days, 100)
    expect(s).toMatchObject({ actualDays: 1, onHandDays: 1 })
    expect(s.cells.soldRooms.value).toBe(110)
    expect(s.cells.occupancy.value).toBeCloseTo(0.55)
    expect(s.cells.adr.value).toBe(12000)
    expect(s.cells.revenue.value).toBe(960000)
    // 着地の見込み = 実績 80 室 + 想定 75 室 − 予算 140 室
    expect(s.cells.soldRooms.budgetDiff).toBe(15)
    expect(s.cells.soldRooms.ai).toBe(150)
    expect(s.yoy.revenue).toBeCloseTo(0.6)
    expect(s.includesOnHandRevenue).toBe(false)
  })

  it("先の日の予約に売上（予約明細から）があれば、ADR・REV-Per・売上は 実績＋予約", () => {
    const withRevenue = [days[0], { ...days[1], onHand: { soldRooms: 30, occupancy: 0.3, adr: 10000, revPar: 3000, revenue: 300000 } }]
    const s = summarizeFigures(withRevenue, 100)
    expect(s.includesOnHandRevenue).toBe(true)
    expect(s.cells.revenue.value).toBe(1260000)
    expect(s.cells.adr.value).toBeCloseTo(1260000 / 110)
    expect(s.cells.revPar.value).toBeCloseTo(1260000 / 200)
  })

  it("予約ADRの月計は室料の分かる室数だけで割り、予約0室の日は売上0にする", () => {
    const partial = [days[0], { ...days[1], onHand: { soldRooms: 30, occupancy: 0.3, adr: 15000, revPar: 3000, revenue: 300000, revenueRooms: 20 } }]
    expect(summarizeFigures(partial, 100).cells.adr.value).toBeCloseTo(1260000 / 100)
    const empty = [days[0], { ...days[1], onHand: { soldRooms: 0, occupancy: 0, adr: null, revPar: null, revenue: null, revenueRooms: 0 } }]
    const s = summarizeFigures(empty, 100)
    expect(s.includesOnHandRevenue).toBe(true)
    expect(s.cells.revenue.value).toBe(960000)
  })

  it("実績の室料が不明な日は月計ADR・REV-Perの分母に入れず、販売室数には入れる", () => {
    const missingRevenue: DailyPerformanceDay = {
      date: "2026-10-02",
      actual: { soldRooms: 40, occupancy: 0.4, adr: null, revPar: null, revenue: null },
      onHand: null,
      budget: m(70, 10000),
      ai: null,
      lastYearDate: "2025-10-03",
      lastYear: null,
    }
    const input = [days[0], missingRevenue]
    const s = summarizeFigures(input, 100)
    expect(s.cells.soldRooms.value).toBe(120)
    expect(s.cells.occupancy.value).toBeCloseTo(0.6)
    expect(s.cells.revenue.value).toBe(960000)
    expect(s.cells.adr.value).toBe(12000)
    expect(s.cells.revPar.value).toBe(9600)
    const variance = summarizeVariance(input, 100)
    expect(variance.actual?.soldRooms).toBe(120)
    expect(variance.actual?.occupancy).toBeCloseTo(0.6)
    expect(variance.actual?.revenue).toBe(960000)
    expect(variance.actual?.adr).toBe(12000)
    expect(variance.actual?.revPar).toBe(9600)
  })
})

describe("buildDayPaceRows（日のグラフ）", () => {
  const curve: BookingCurve = {
    hotelId: "h",
    stayDate: "2026-10-10",
    totalRooms: 100,
    points: [
      { daysBefore: 200, roomsBooked: 1, occupancy: 0.01 },
      { daysBefore: 90, roomsBooked: 20, occupancy: 0.2 },
      { daysBefore: 30, roomsBooked: 50, occupancy: 0.5 },
    ],
    reference: { date: "2025-10-11", points: [{ daysBefore: 90, roomsBooked: 16, occupancy: 0.16 }, { daysBefore: 30, roomsBooked: 2, occupancy: 0.02 }], finalRooms: 70, finalOccupancy: 0.7, adr: 10000 },
    budget: { rooms: 75, occupancy: 0.75, adr: 12000 },
    prediction: { occupancy: 0.8, rooms: 80, adr: 12000 },
    actual: { soldRooms: 82, occupancy: 0.82, adr: 12500 },
  }

  it("180日前より古い記録は外し、結果の出た日は残日数0に結果を置く", () => {
    const rows = buildDayPaceRows(curve)
    expect(rows.map((r) => r.daysBefore)).toEqual([90, 30, 0])
    expect(rows[0].budget).toBeCloseTo(0.2 - 0.75)
    expect(rows[0].ai).toBeCloseTo(0.2 - 0.8)
    expect(rows[0].yoy).toBeCloseTo(20 / 16 - 1)
    // 前年の予約が3室未満なら比べない
    expect(rows[1].yoy).toBeNull()
    // 結果 82室 vs 前年の最終 70室
    expect(rows[2].yoy).toBeCloseTo(82 / 70 - 1)
    expect(rows[2].budget).toBeCloseTo(0.07)
  })

  it("販売停止のある日は、室数を客室数で割り直さずAPIの販売可能室数ベースの稼働率で差を出す", () => {
    const rows = buildDayPaceRows({
      ...curve,
      points: [{ daysBefore: 30, roomsBooked: 50, occupancy: 0.625 }], // 100室中20室停止
      actual: { soldRooms: 66, occupancy: 0.825, adr: 12500 },
    })
    expect(rows[0].budget).toBeCloseTo(0.625 - 0.75)
    expect(rows[0].ai).toBeCloseTo(0.625 - 0.8)
    expect(rows[1].budget).toBeCloseTo(0.825 - 0.75)
  })
})

describe("buildMonthPaceRows（月のグラフ — 月全体の 180日前 → 結果）", () => {
  it("月の予約の稼働率を予算・AI の予測と比べ、前年同曜日の同じ時点との比を出す", () => {
    const rows = buildMonthPaceRows({
      hotelId: "h",
      year: 2026,
      month: 9,
      totalRooms: 100,
      days: 30,
      budgetRooms: 2340,
      budgetOccupancy: 0.78,
      aiRooms: 2100,
      aiOccupancy: 0.7,
      points: [
        { daysBefore: 90, rooms: 660, occupancy: 0.22, comparableRooms: 660, lastYearRooms: 600 },
        { daysBefore: 0, rooms: 2085, occupancy: 0.695, comparableRooms: 2000, lastYearRooms: 2 },
      ],
    })
    expect(rows[0].daysBefore).toBe(90)
    expect(rows[0].budget).toBeCloseTo(0.22 - 0.78)
    expect(rows[0].ai).toBeCloseTo(0.22 - 0.7)
    expect(rows[0].yoy).toBeCloseTo(0.1)
    // 前年の予約が少なすぎれば比べない
    expect(rows[1].yoy).toBeNull()
  })
})
