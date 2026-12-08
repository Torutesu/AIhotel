// レポートの期間（四半期・年次・カスタム）を年度の起算月から決める（純関数）

export type PeriodReportKind = "quarterly" | "annual" | "custom"

export interface ReportRange {
  fromYear: number
  fromMonth: number
  months: number
  kind: PeriodReportKind
}

export const MAX_REPORT_MONTHS = 24

/** 年度の起算月から数えて、その月が年度の何か月目か（0 始まり） */
function monthIndexInFiscalYear(month: number, fiscalStart: number): number {
  return (month - fiscalStart + 12) % 12
}

/** 選んだ月を含む年度の四半期（起算月から3か月ずつ） */
export function quarterRange(year: number, month: number, fiscalStart = 4): ReportRange {
  const index = monthIndexInFiscalYear(month, fiscalStart)
  const back = index % 3
  const start = shiftMonth(year, month, -back)
  return { ...start, months: 3, kind: "quarterly" }
}

/** 選んだ月を含む年度（起算月から12か月） */
export function fiscalYearRange(year: number, month: number, fiscalStart = 4): ReportRange {
  const start = shiftMonth(year, month, -monthIndexInFiscalYear(month, fiscalStart))
  return { ...start, months: 12, kind: "annual" }
}

/** 開始と終わりの年月（YYYY-MM）から。終わりが前なら error */
export function customRange(from: string, to: string): { range?: ReportRange; error?: string } {
  const [fy, fm] = from.split("-").map(Number)
  const [ty, tm] = to.split("-").map(Number)
  if (!fy || !fm || !ty || !tm) return { error: "期間を選んでください" }
  const months = (ty - fy) * 12 + (tm - fm) + 1
  if (months < 1) return { error: "終わりの月は初めの月以降にしてください" }
  if (months > MAX_REPORT_MONTHS) return { error: `期間は${MAX_REPORT_MONTHS}か月までにしてください` }
  return { range: { fromYear: fy, fromMonth: fm, months, kind: "custom" } }
}

export function shiftMonth(year: number, month: number, delta: number): { fromYear: number; fromMonth: number } {
  const index = year * 12 + (month - 1) + delta
  return { fromYear: Math.floor(index / 12), fromMonth: (index % 12) + 1 }
}

/** 「2026年4月〜2026年6月」 */
export function rangeLabel(range: ReportRange): string {
  const end = shiftMonth(range.fromYear, range.fromMonth, range.months - 1)
  return `${range.fromYear}年${range.fromMonth}月〜${end.fromYear}年${end.fromMonth}月`
}
