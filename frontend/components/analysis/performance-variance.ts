// 日別パフォーマンスの差異の計算（2026-10 の画面修正。分析 > 実績推移 > 日別パフォーマンス）。
// 予算差異・AI想定差異 = 実績 − 予算（AI の予測）。稼働率は 0〜1 の差（画面は % 表記）、ADR・REV-Per・室料売上は円。
// 前年比 = 前年同曜日（364日前）と比べる。稼働率は差、ADR・REV-Per・室料売上は伸び率（%）。
// 「実数と想定値で見る」（PDF c分析01実績推移2）: 項目ごとに 実数（過去は実績、先の日は今の予約実数）・AI の想定・予算・予算差異を並べる。
// 画面から切り離した純関数にしてテストで固定する。

import type { BookingCurve, DailyPerformanceDay, DayMetrics, MonthPace } from "@/lib/api"

export type VarianceMetric = "occupancy" | "adr" | "revPar" | "revenue"

export type VarianceSet = Record<VarianceMetric, number | null>

const EMPTY: VarianceSet = { occupancy: null, adr: null, revPar: null, revenue: null }

/** 実績 − 比べる相手。どちらかが欠けていれば null */
export function differenceOf(actual: DayMetrics | null, target: DayMetrics | null): VarianceSet {
  if (!actual || !target) return EMPTY
  const diff = (a: number | null, b: number | null) => (a == null || b == null ? null : a - b)
  return {
    occupancy: diff(actual.occupancy, target.occupancy),
    adr: diff(actual.adr, target.adr),
    revPar: diff(actual.revPar, target.revPar),
    revenue: diff(actual.revenue, target.revenue),
  }
}

/** 前年比。稼働率は pt 差、それ以外は 実績 ÷ 前年 − 1 */
export function yearOverYearOf(actual: DayMetrics | null, lastYear: DayMetrics | null): VarianceSet {
  if (!actual || !lastYear) return EMPTY
  const growth = (a: number | null, b: number | null) => (a == null || b == null || b === 0 ? null : a / b - 1)
  return {
    occupancy: actual.occupancy == null || lastYear.occupancy == null ? null : actual.occupancy - lastYear.occupancy,
    adr: growth(actual.adr, lastYear.adr),
    revPar: growth(actual.revPar, lastYear.revPar),
    revenue: growth(actual.revenue, lastYear.revenue),
  }
}

export interface VarianceRow {
  date: string
  day: number
  dow: number
  hasActual: boolean
  actual: DayMetrics | null
  budget: VarianceSet
  ai: VarianceSet
  yoy: VarianceSet
}

export function buildVarianceRows(days: DailyPerformanceDay[]): VarianceRow[] {
  return days.map((d) => {
    const [y, m, dd] = d.date.split("-").map(Number)
    return {
      date: d.date,
      day: dd,
      dow: new Date(y, m - 1, dd).getDay(),
      hasActual: d.actual != null,
      actual: d.actual,
      budget: differenceOf(d.actual, d.budget),
      ai: differenceOf(d.actual, d.ai),
      yoy: yearOverYearOf(d.actual, d.lastYear),
    }
  })
}

/** 日の販売可能室数（故障・休館を除く — A-01）。API が返さないときは客室数 */
const capacityOf = (d: Pick<DailyPerformanceDay, "availableRooms">, totalRooms: number) => d.availableRooms ?? totalRooms

/**
 * 指標を日ごとに足し上げた月の値（ADR = 売上 ÷ 室数、REV-Per = 売上 ÷ 販売可能室数の合計）。
 * capacities は list と同じ並びの日の販売可能室数。
 * 1日でも値の欠けた指標は出さない（欠けた日を 0 と数えると、予算未登録の月に差異が実績そのものになる）
 */
function totalOf(list: Array<DayMetrics | null>, capacities: number[]): DayMetrics | null {
  if (list.length === 0 || list.some((m) => m == null)) return null
  const valid = list as DayMetrics[]
  const sumOf = (pick: (m: DayMetrics) => number | null) =>
    valid.every((m) => pick(m) != null) ? valid.reduce((s, m) => s + (pick(m) as number), 0) : null
  const rooms = sumOf((m) => m.soldRooms)
  const revenue = sumOf((m) => m.revenue)
  const capacity = capacities.reduce((a, b) => a + b, 0)
  return {
    soldRooms: rooms,
    occupancy: rooms != null && capacity > 0 ? rooms / capacity : null,
    adr: rooms != null && revenue != null && rooms > 0 ? revenue / rooms : null,
    revPar: revenue != null && capacity > 0 ? revenue / capacity : null,
    revenue,
  }
}

/**
 * 実績の月計。室料の無い日も販売室数・稼働率には入れるが、ADR・REV-Per の分母には入れない。
 * 差異の計算には使わず、分からない日を 0 と数えた比較は出さない
 */
function totalActualOf(list: Array<DayMetrics | null>, capacities: number[]): DayMetrics | null {
  const rows = list
    .map((metrics, i) => ({ metrics, capacity: capacities[i] ?? 0 }))
    .filter((r): r is { metrics: DayMetrics; capacity: number } => r.metrics != null)
  if (rows.length === 0) return null
  const hasRooms = rows.some((r) => r.metrics.soldRooms != null)
  const soldRooms = hasRooms ? rows.reduce((a, r) => a + (r.metrics.soldRooms ?? 0), 0) : null
  const capacity = rows.reduce((a, r) => a + r.capacity, 0)
  const revenueRows = rows.filter((r) => r.metrics.revenue != null)
  const revenue = revenueRows.length > 0 ? revenueRows.reduce((a, r) => a + (r.metrics.revenue ?? 0), 0) : null
  const revenueForAdrRows = revenueRows.filter((r) => r.metrics.soldRooms != null)
  const revenueForAdr = revenueForAdrRows.reduce((a, r) => a + (r.metrics.revenue ?? 0), 0)
  const revenueRooms = revenueForAdrRows.reduce((a, r) => a + (r.metrics.soldRooms ?? 0), 0)
  const revenueCapacity = revenueRows.reduce((a, r) => a + r.capacity, 0)
  return {
    soldRooms,
    occupancy: soldRooms != null && capacity > 0 ? soldRooms / capacity : null,
    adr: revenueRooms > 0 ? revenueForAdr / revenueRooms : null,
    revPar: revenue != null && revenueCapacity > 0 ? revenue / revenueCapacity : null,
    revenue,
  }
}

/** 月計: 結果の出た日だけで、実績と比べる相手を同じ日の集合で足し上げてから差を取る */
export function summarizeVariance(days: DailyPerformanceDay[], totalRooms: number) {
  const done = days.filter((d) => d.actual != null)
  const caps = (list: DailyPerformanceDay[]) => list.map((d) => capacityOf(d, totalRooms))
  const actual = totalActualOf(done.map((d) => d.actual), caps(done))
  const pick = (f: (d: DailyPerformanceDay) => DayMetrics | null, targetCapacityOf?: (d: DailyPerformanceDay) => number) => {
    // 比べる相手の値がある日だけ（予算が未登録なら日割り予算の項目はすべて null）
    const pairs = done.filter((d) => {
      const target = f(d)
      return target != null && (target.soldRooms != null || target.revenue != null)
    })
    const targetCaps = (list: DailyPerformanceDay[]) => list.map((d) => targetCapacityOf?.(d) ?? capacityOf(d, totalRooms))
    return { actual: totalOf(pairs.map((d) => d.actual), caps(pairs)), target: totalOf(pairs.map(f), targetCaps(pairs)) }
  }
  // 予算・AI の稼働率は販売停止を引かない客室数ベース（P1-10）。実績側だけ販売可能室数で割る
  const budget = pick((d) => d.budget, () => totalRooms)
  const ai = pick((d) => d.ai, () => totalRooms)
  // 前年の稼働率は今年ではなく前年の販売可能室数で割る。取り込んだ値の無い古い実績は客室数に戻す
  const lastYear = pick((d) => d.lastYear, (d) => d.lastYear?.availableRooms ?? totalRooms)
  return {
    days: done.length,
    actual,
    budget: differenceOf(budget.actual, budget.target),
    ai: differenceOf(ai.actual, ai.target),
    yoy: yearOverYearOf(lastYear.actual, lastYear.target),
  }
}

// ---- 実数と想定値（PDF c分析01実績推移2: 販売室数・想定販売数、稼働率・想定稼働率…と並べ、予算・予算差異は想定値に並べる）----

export type FigureMetric = "soldRooms" | VarianceMetric

export const FIGURE_METRICS: FigureMetric[] = ["soldRooms", "occupancy", "adr", "revPar", "revenue"]

export interface FigureCell {
  /** 実数（過去は実績、先の日は今の予約実数。予約の単価・売上は予約明細に売上があるときだけ） */
  value: number | null
  /** AI の想定 */
  ai: number | null
  budget: number | null
  /** 予算差異 = 結果（先の日は AI の想定）− 予算 */
  budgetDiff: number | null
}

export interface FigureRow {
  date: string
  day: number
  dow: number
  hasActual: boolean
  /** 予約実数の日（結果がまだで、今の予約の記録がある） */
  hasOnHand: boolean
  cells: Record<FigureMetric, FigureCell>
  yoy: VarianceSet
}

function figureCells(value: DayMetrics | null, ai: DayMetrics | null, budget: DayMetrics | null, landing: DayMetrics | null): Record<FigureMetric, FigureCell> {
  const cells = {} as Record<FigureMetric, FigureCell>
  for (const metric of FIGURE_METRICS) {
    const b = budget?.[metric] ?? null
    const l = landing?.[metric] ?? null
    cells[metric] = { value: value?.[metric] ?? null, ai: ai?.[metric] ?? null, budget: b, budgetDiff: l == null || b == null ? null : l - b }
  }
  return cells
}

export function buildFigureRows(days: DailyPerformanceDay[]): FigureRow[] {
  return days.map((d) => {
    const [y, m, dd] = d.date.split("-").map(Number)
    return {
      date: d.date,
      day: dd,
      dow: new Date(y, m - 1, dd).getDay(),
      hasActual: d.actual != null,
      hasOnHand: d.actual == null && d.onHand != null,
      cells: figureCells(d.actual ?? d.onHand, d.ai, d.budget, d.actual ?? d.ai),
      yoy: yearOverYearOf(d.actual, d.lastYear),
    }
  })
}

/**
 * 月計（実数と想定値）。実数の販売室数・稼働率は 実績＋予約（実績か予約の記録がある日で数える。バックエンドの曜日別と同じ）、
 * ADR・REV-Per・室料売上は結果の出た日だけ。想定・予算は月の全日、予算差異は 結果＋先の日の想定（着地の見込み）− 予算
 */
export function summarizeFigures(days: DailyPerformanceDay[], totalRooms: number) {
  const done = days.filter((d) => d.actual != null)
  const pending = days.filter((d) => d.actual == null && d.onHand?.soldRooms != null)
  const caps = (list: DailyPerformanceDay[]) => list.map((d) => capacityOf(d, totalRooms))
  const sumCaps = (list: DailyPerformanceDay[]) => caps(list).reduce((a, b) => a + b, 0)
  const actualRooms = done.reduce((a, d) => a + (d.actual?.soldRooms ?? 0), 0)
  const rooms = actualRooms + pending.reduce((a, d) => a + (d.onHand?.soldRooms ?? 0), 0)
  const countedDays = done.length + pending.length
  // 先の日の予約の売上（予約明細から — P2-6）が全部の日にあれば、実績＋予約で ADR・REV-Per・売上を出す。無ければ結果の出た日だけ。
  // 0室の日は売上0と分かる。ADRの分母は売上に入っている室数だけ（室料不明の予約・実績の室数を入れない）
  const withRevenue = pending.length > 0 && pending.every((d) => d.onHand?.revenue != null || d.onHand?.soldRooms === 0)
  const actualWithRevenue = done.filter((d) => d.actual?.revenue != null)
  const actualRevenue = actualWithRevenue.reduce((a, d) => a + (d.actual?.revenue ?? 0), 0)
  const actualRevenueRooms = actualWithRevenue.reduce((a, d) => a + (d.actual?.soldRooms ?? 0), 0)
  const onHandRevenue = withRevenue ? pending.reduce((a, d) => a + (d.onHand?.revenue ?? 0), 0) : 0
  const onHandRevenueRooms = withRevenue
    ? pending.reduce((a, d) => a + (d.onHand?.revenueRooms ?? (d.onHand?.revenue != null ? (d.onHand?.soldRooms ?? 0) : 0)), 0)
    : 0
  const revenue = actualWithRevenue.length > 0 || withRevenue ? actualRevenue + onHandRevenue : null
  const revenueRooms = actualRevenueRooms + onHandRevenueRooms
  const countedCapacity = sumCaps(done) + sumCaps(pending)
  const revenueCapacity = sumCaps(actualWithRevenue) + (withRevenue ? sumCaps(pending) : 0)
  const value: DayMetrics = {
    soldRooms: countedDays > 0 ? rooms : null,
    occupancy: countedDays > 0 && countedCapacity > 0 ? rooms / countedCapacity : null,
    adr: revenue != null && revenueRooms > 0 ? revenue / revenueRooms : null,
    revPar: revenue != null && revenueCapacity > 0 ? revenue / revenueCapacity : null,
    revenue,
  }
  // 着地は実績の日だけ販売可能室数、AI の予測の日は客室数で割る（P1-10）
  const landing = totalOf(
    days.map((d) => d.actual ?? d.ai),
    days.map((d) => (d.actual != null ? capacityOf(d, totalRooms) : totalRooms)),
  )
  const physicalCaps = days.map(() => totalRooms)
  const budget = totalOf(days.map((d) => d.budget), physicalCaps)
  const ai = totalOf(days.map((d) => d.ai), physicalCaps)
  const lastYear = done.filter((d) => d.lastYear != null)
  return {
    actualDays: done.length,
    onHandDays: pending.length,
    /** ADR・REV-Per・売上に先の日の予約の売上を含めたか */
    includesOnHandRevenue: withRevenue,
    cells: figureCells(value, ai, budget, landing),
    yoy: yearOverYearOf(
      totalOf(lastYear.map((d) => d.actual), caps(lastYear)),
      totalOf(lastYear.map((d) => d.lastYear), lastYear.map((d) => d.lastYear?.availableRooms ?? totalRooms)),
    ),
  }
}

// ---- 日のグラフ（選んだ日の 180日前 → 結果）----

export interface DayPaceRow {
  daysBefore: number
  /** 予約（結果）の稼働率 − 予算稼働率（pt を 0〜1 の差で持つ） */
  budget: number | null
  /** 予約（結果）の稼働率 − AI の予測稼働率 */
  ai: number | null
  /** 予約室数 ÷ 前年同曜日の同じ残日数の予約室数 − 1 */
  yoy: number | null
}

export const DAY_PACE_MAX_LEAD = 180

/**
 * 選んだ宿泊日について、残日数ごとの「その時点の予約」と予算・AI・前年同曜日の差を並べる。
 * 予約の記録がある残日数だけ値が入る。結果の出た日は残日数0を結果（販売室数）にする
 */
export function buildDayPaceRows(curve: BookingCurve): DayPaceRow[] {
  const own = new Map(curve.points.map((p) => [p.daysBefore, { rooms: p.roomsBooked, occupancy: p.occupancy }]))
  if (curve.actual?.soldRooms != null) own.set(0, { rooms: curve.actual.soldRooms, occupancy: curve.actual.occupancy })
  const reference = new Map((curve.reference?.points ?? []).map((p) => [p.daysBefore, p.roomsBooked]))
  if (curve.reference?.finalRooms != null && !reference.has(0)) reference.set(0, curve.reference.finalRooms)
  const budgetOcc = curve.budget?.occupancy ?? null
  const aiOcc = curve.prediction?.occupancy ?? null
  const leads = [...own.keys()].filter((l) => l <= DAY_PACE_MAX_LEAD).sort((a, b) => b - a)
  return leads.map((lead) => {
    const point = own.get(lead) as { rooms: number; occupancy: number | null }
    const ly = reference.get(lead)
    return {
      daysBefore: lead,
      budget: point.occupancy != null && budgetOcc != null ? point.occupancy - budgetOcc : null,
      ai: point.occupancy != null && aiOcc != null ? point.occupancy - aiOcc : null,
      yoy: ly != null && ly >= 3 ? point.rooms / ly - 1 : null,
    }
  })
}

/**
 * 月のグラフ（月全体の 180日前 → 結果）。月の予約室数の合計を、予算・AI の予測の合計・前年同曜日の同じ時点と比べる。
 * 日のグラフと同じ形の行にする
 */
export function buildMonthPaceRows(pace: MonthPace): DayPaceRow[] {
  return pace.points.map((p) => ({
    daysBefore: p.daysBefore,
    budget: p.occupancy != null && pace.budgetOccupancy != null ? p.occupancy - pace.budgetOccupancy : null,
    ai: p.occupancy != null && pace.aiOccupancy != null ? p.occupancy - pace.aiOccupancy : null,
    yoy: p.comparableRooms != null && p.lastYearRooms != null && p.lastYearRooms >= 3 ? p.comparableRooms / p.lastYearRooms - 1 : null,
  }))
}
