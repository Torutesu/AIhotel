"use client"

// KPI進捗状況（U-15 で dashboard-tab.tsx から分割）
// GET /dashboard/kpi の summary / comparison / simulation を表示する。

import { useEffect, useMemo, useState } from "react"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { DataTableViewport } from "@/components/ui/data-table-viewport"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/error-state"
import { api, ApiClientError, type DashboardKpi, type PricingCalendar } from "@/lib/api"
import { useApiQuery } from "@/hooks/use-api-query"
import { LabeledMonthPicker } from "@/components/month-picker"
import { parseMonthStr, startOfTodayJst } from "@/lib/date"
import { monthlyOnHand } from "@/lib/kpi-on-hand"
import { formatDor, formatPercent, formatRatio, formatYen, isRatioNegative as ratioNegative } from "@/lib/format"

/** KPI進捗表に表示できる指標（設定タブで施設ごとに選択する。F-DASH-01） */
export const ALL_KPI_KEYS = [
  "roomRevenue",
  "soldRooms",
  "adr",
  "occupancyRate",
  "revPar",
  "guests",
  "dor",
  "guestUnitPrice",
] as const

// KPI進捗の表示月数（開始月からの相対。F-DASH-01）
const MONTH_SPAN_OPTIONS = [
  { value: "1", label: "1か月" },
  { value: "3", label: "3か月" },
  { value: "6", label: "6か月" },
  { value: "12", label: "12か月" },
]

// 値そのものが提供されないことを示す表示（0 や月次値で埋めない — #54）
const EM_DASH = "—"

// KPI進捗の比較軸（F-DASH-02）
type ComparisonAxisKey = "toDate" | "cumulative" | "fiscalYear"


interface KpiProgressSectionProps {
  hotelId: string
  kpi: DashboardKpi | null
  loading: boolean
  year: number
  month: number
  /** 設定タブで選択された表示項目 */
  visibleKpiKeys: string[]
}

/**
 * 開始月からNか月ぶんの KPI を単月APIの並列取得で集める（F-DASH-01）。
 * 失敗時は黙って単月表示に戻さず error を返す（サイレントフォールバック禁止 — #80）。
 */
export function useMultiMonthKpis(hotelId: string, year: number, month: number, span: number) {
  const [kpis, setKpis] = useState<DashboardKpi[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // retry() で取得をやり直すためのカウンタ
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!hotelId || span <= 1) {
      setKpis([])
      setError(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    const targets = Array.from({ length: span }, (_, i) => {
      const offset = month - 1 + i
      return { year: year + Math.floor(offset / 12), month: (offset % 12) + 1 }
    })
    Promise.all(targets.map((t) => api.dashboardKpi(hotelId, t.year, t.month)))
      .then((results) => {
        if (!cancelled) setKpis(results)
      })
      .catch((err) => {
        if (cancelled) return
        setKpis([])
        setError(err instanceof ApiClientError ? err.message : "複数月のKPIの取得に失敗しました")
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [hotelId, year, month, span, attempt])

  return { kpis, loading, error, retry: () => setAttempt((n) => n + 1) }
}

export function KpiProgressSection({
  hotelId,
  kpi,
  loading,
  year,
  month,
  visibleKpiKeys,
}: KpiProgressSectionProps) {
  // KPI進捗の比較軸（F-DASH-02: 本日まで／累計進捗／年度累計）
  const [comparisonAxis, setComparisonAxis] = useState<ComparisonAxisKey>("toDate")
  // KPI進捗の表示月数（1/3/6/12か月。開始月＝上部で選択中の対象年月）
  const [monthSpan, setMonthSpan] = useState("3")
  const [trendPeriod, setTrendPeriod] = useState(`${year}-${String(month).padStart(2, "0")}`)
  const trend = parseMonthStr(trendPeriod)
  const { data: calendar, loading: calendarLoading, error: calendarError, reload: reloadCalendar } = useApiQuery<PricingCalendar>(
    hotelId ? () => api.pricingCalendar(hotelId, year, month) : null,
    [hotelId, year, month], "予約込みのKPIを取得できませんでした",
  )
  const onHand = monthlyOnHand(calendar?.hotelId === hotelId && calendar.year === year && calendar.month === month ? calendar : null)
  const onHandValue = (key: string) => {
    if (comparisonAxis === "fiscalYear") return "—"
    if (calendarLoading) return "読込中"
    const value = onHand[key]
    if (value == null) return "未取得"
    if (key === "occupancyRate") return formatPercent(value)
    if (key === "soldRooms") return `${value.toLocaleString()}室`
    if (key === "guests") return `${value.toLocaleString()}人`
    if (key === "dor") return formatDor(value)
    return formatYen(value)
  }
  const onHandRatio = (key: string, previous = false) => {
    const c = kpi?.comparison
    const denominator = key === "roomRevenue" ? (previous ? c?.lastYearRevenue : c?.budgetRevenue)
      : key === "adr" ? (previous ? c?.lastYearAdr : c?.budgetAdr)
      : key === "occupancyRate" ? (previous ? c?.lastYearOccupancy : c?.budgetOccupancy) : null
    return comparisonAxis === "fiscalYear" ? "—" : formatRatio(onHand[key], denominator)
  }
  // 複数月表示時の各月KPI
  const {
    kpis: spanKpis,
    loading: spanLoading,
    error: spanError,
    retry: retrySpan,
  } = useMultiMonthKpis(hotelId, trend.year, trend.month, Number(monthSpan))

  const { data: trendCalendars, loading: trendLoading, error: trendError, reload: reloadTrend } = useApiQuery<PricingCalendar[]>(
    hotelId ? () => Promise.all(Array.from({ length: Number(monthSpan) }, (_, i) => {
      const date = new Date(trend.year, trend.month - 1 + i, 1)
      return api.pricingCalendar(hotelId, date.getFullYear(), date.getMonth() + 1)
    })) : null,
    [hotelId, trend.year, trend.month, monthSpan], "月別の予約データを取得できませんでした",
  )

  const axis = useMemo(() => {
    if (!kpi?.comparison) return null
    return kpi.comparison[comparisonAxis] ?? null
  }, [kpi, comparisonAxis])

  // 選択中の軸の集計日数（年度累計なら年度開始月からの実績日数）
  const axisActualDays = useMemo(
    () => kpi?.comparison?.actualSummary?.[comparisonAxis]?.actualDays ?? null,
    [kpi, comparisonAxis]
  )

  const axisMissingDays = kpi?.comparison?.actualSummary?.[comparisonAxis]?.missingDays ?? 0

  // KPI進捗テーブル用の行（実データのみ。バックエンドが提供しない比較値は「-」表示）
  const kpiRows = useMemo(() => {
    if (!kpi) return []
    const { comparison, simulation } = kpi
    // 選択中の比較軸に対応する実績サマリー（#54）。
    // 年度累計軸で当月実績へフォールバックすると「年度売上 ÷ 販売室数」が
    // 表示中のADRと合わなくなるため、軸の実績が取得できないときは「—」にする。
    const actual = comparison?.actualSummary?.[comparisonAxis] ?? null
    // 実績が1日も登録されていない期間は、実績ゼロではなく「未登録」として扱う（U-11）
    const hasActuals = (actual?.actualDays ?? 0) > 0
    const actualOr = (value: (s: NonNullable<typeof actual>) => string) =>
      actual == null ? EM_DASH : hasActuals ? value(actual) : "未登録"
    // 実績が無い期間は比率も「0.0%」ではなく「-」にする（実績ゼロと誤解させない — U-11）
    const ratioOr = (value: number | null | undefined) =>
      hasActuals && value != null ? formatPercent(value) : "-"
    const ratioNeg = (value: number | null | undefined) =>
      hasActuals && value != null && value < 0.95

    return [
      {
        key: "roomRevenue",
        label: "室料売上",
        actual: actualOr((a) => formatYen(a.roomRevenue)),
        budgetRatio: ratioOr(axis?.budgetRevenueRatio),
        budgetNegative: ratioNeg(axis?.budgetRevenueRatio),
        lastYearRatio: ratioOr(axis?.lastYearRevenueRatio),
        lastYearNegative: ratioNeg(axis?.lastYearRevenueRatio),
        aiPrediction: formatYen(simulation?.projectedRevenue),
        aiBudgetRatio: formatRatio(simulation?.projectedRevenue, comparison?.budgetRevenue),
        aiBudgetNegative: ratioNegative(simulation?.projectedRevenue, comparison?.budgetRevenue),
        aiLastYearRatio: formatRatio(simulation?.projectedRevenue, comparison?.lastYearRevenue),
        aiLastYearNegative: ratioNegative(simulation?.projectedRevenue, comparison?.lastYearRevenue),
      },
      {
        key: "soldRooms",
        label: "販売室数",
        actual: actualOr((a) => (a.soldRooms == null ? EM_DASH : `${a.soldRooms.toLocaleString()}室`)),
        budgetRatio: "-",
        budgetNegative: false,
        lastYearRatio: "-",
        lastYearNegative: false,
        aiPrediction: "-",
        aiBudgetRatio: "-",
        aiBudgetNegative: false,
        aiLastYearRatio: "-",
        aiLastYearNegative: false,
      },
      {
        key: "adr",
        label: "ADR",
        actual: actualOr((a) => formatYen(a.adr)),
        budgetRatio: ratioOr(axis?.budgetAdrRatio),
        budgetNegative: ratioNeg(axis?.budgetAdrRatio),
        lastYearRatio: ratioOr(axis?.lastYearAdrRatio),
        lastYearNegative: ratioNeg(axis?.lastYearAdrRatio),
        aiPrediction: formatYen(simulation?.projectedAdr),
        aiBudgetRatio: formatRatio(simulation?.projectedAdr, comparison?.budgetAdr),
        aiBudgetNegative: ratioNegative(simulation?.projectedAdr, comparison?.budgetAdr),
        aiLastYearRatio: formatRatio(simulation?.projectedAdr, comparison?.lastYearAdr),
        aiLastYearNegative: ratioNegative(simulation?.projectedAdr, comparison?.lastYearAdr),
      },
      {
        key: "occupancyRate",
        label: "稼働率",
        actual: actualOr((a) => formatPercent(a.occupancyRate)),
        budgetRatio: ratioOr(axis?.budgetOccupancyRatio),
        budgetNegative: ratioNeg(axis?.budgetOccupancyRatio),
        lastYearRatio: ratioOr(axis?.lastYearOccupancyRatio),
        lastYearNegative: ratioNeg(axis?.lastYearOccupancyRatio),
        aiPrediction: formatPercent(simulation?.projectedOccupancy),
        aiBudgetRatio: formatRatio(simulation?.projectedOccupancy, comparison?.budgetOccupancy),
        aiBudgetNegative: ratioNegative(simulation?.projectedOccupancy, comparison?.budgetOccupancy),
        aiLastYearRatio: formatRatio(simulation?.projectedOccupancy, comparison?.lastYearOccupancy),
        aiLastYearNegative: ratioNegative(simulation?.projectedOccupancy, comparison?.lastYearOccupancy),
      },
      {
        key: "revPar",
        label: "REV-Per",
        actual: actualOr((a) => formatYen(a.revPar)),
        budgetRatio: "-",
        budgetNegative: false,
        lastYearRatio: "-",
        lastYearNegative: false,
        aiPrediction: formatYen(simulation?.projectedRevPar),
        aiBudgetRatio: "-",
        aiBudgetNegative: false,
        aiLastYearRatio: "-",
        aiLastYearNegative: false,
      },
      {
        key: "guests",
        label: "宿泊人数",
        actual: actualOr((a) => (a.guests == null ? EM_DASH : `${a.guests.toLocaleString()}人`)),
        budgetRatio: "-",
        budgetNegative: false,
        lastYearRatio: "-",
        lastYearNegative: false,
        aiPrediction: "-",
        aiBudgetRatio: "-",
        aiBudgetNegative: false,
        aiLastYearRatio: "-",
        aiLastYearNegative: false,
      },
      {
        key: "dor",
        label: "DOR",
        actual: actualOr((a) => formatDor(a.dor)),
        budgetRatio: "-",
        budgetNegative: false,
        lastYearRatio: "-",
        lastYearNegative: false,
        aiPrediction: "-",
        aiBudgetRatio: "-",
        aiBudgetNegative: false,
        aiLastYearRatio: "-",
        aiLastYearNegative: false,
      },
      {
        key: "guestUnitPrice",
        label: "客単価",
        actual: actualOr((a) => formatYen(a.guestUnitPrice)),
        budgetRatio: "-",
        budgetNegative: false,
        lastYearRatio: "-",
        lastYearNegative: false,
        aiPrediction: "-",
        aiBudgetRatio: "-",
        aiBudgetNegative: false,
        aiLastYearRatio: "-",
        aiLastYearNegative: false,
      },
    ]
  }, [kpi, comparisonAxis, axis])

  // 設定タブで選択された表示項目のみに絞る（F-DASH-01）
  const visibleKpiRows = useMemo(
    () => kpiRows.filter((row) => visibleKpiKeys.includes(row.key)),
    [kpiRows, visibleKpiKeys]
  )

  // 複数月表示（F-DASH-01）: 指標×月のマトリクス。実績値のみを月ごとに並べる
  const multiMonthTable = useMemo(() => {
    if (Number(monthSpan) <= 1 || spanKpis.length === 0) return null

    const columns = spanKpis.map((k) => ({
      key: `${k.year}-${k.month}`,
      label: `${k.year}/${String(k.month).padStart(2, "0")}`,
    }))

    // 実績が1日も無い月は「未登録」を返す（実績ゼロと区別する — U-11）
    const withActuals =
      (format: (k: DashboardKpi) => string) =>
      (k: DashboardKpi): string =>
        k.summary.actualDays > 0 ? format(k) : "未登録"

    const formatters: Record<string, (k: DashboardKpi) => string> = {
      roomRevenue: withActuals((k) => formatYen(k.summary.roomRevenue)),
      soldRooms: withActuals((k) => (k.summary.soldRooms == null ? EM_DASH : `${k.summary.soldRooms.toLocaleString()}室`)),
      adr: withActuals((k) => formatYen(k.summary.adr)),
      occupancyRate: withActuals((k) => formatPercent(k.summary.occupancyRate)),
      revPar: withActuals((k) => formatYen(k.summary.revPar)),
      guests: withActuals((k) => (k.summary.guests == null ? EM_DASH : `${k.summary.guests.toLocaleString()}人`)),
      dor: withActuals((k) => formatDor(k.summary.dor)),
      guestUnitPrice: withActuals((k) => formatYen(k.summary.guestUnitPrice)),
    }

    const labels: Record<string, string> = {
      roomRevenue: "室料売上",
      soldRooms: "販売室数",
      adr: "ADR",
      occupancyRate: "稼働率",
      revPar: "REV-Per",
      guests: "宿泊人数",
      dor: "DOR",
      guestUnitPrice: "客単価",
    }

    const now = startOfTodayJst()
    const currentMonthNumber = now.getFullYear() * 12 + now.getMonth() + 1
    const rows = ALL_KPI_KEYS.filter((key) => visibleKpiKeys.includes(key)).map((key) => ({
      key,
      label: labels[key],
      values: spanKpis.map((k) => {
        const currentOrFuture = k.year * 12 + k.month >= currentMonthNumber
        if (!currentOrFuture) return formatters[key](k)
        const c = trendCalendars?.find(c => c.hotelId === hotelId && c.year === k.year && c.month === k.month) ?? null
        const value = monthlyOnHand(c)[key]
        if (value == null) return "未取得"
        if (key === "occupancyRate") return formatPercent(value)
        if (key === "soldRooms") return `${value.toLocaleString()}室`
    if (key === "guests") return `${value.toLocaleString()}人`
    if (key === "dor") return formatDor(value)
        return formatYen(value)
      }),
    }))

    return { columns, rows }
  }, [monthSpan, spanKpis, visibleKpiKeys, trendCalendars, hotelId])

  // 在庫表（日別・タイプ別残室と比較時点との差分）。日付から決定的に導出するモックデータ

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between flex-wrap gap-2">
        <h2 className="text-lg font-heading font-medium tracking-tight">KPI進捗状況</h2>
        <Select value={comparisonAxis} onValueChange={(value) => setComparisonAxis(value as ComparisonAxisKey)}>
          <SelectTrigger aria-label="KPI集計期間" className="w-52"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="toDate">月集計（{year}年{month}月）</SelectItem>
            <SelectItem value="fiscalYear">年度累計</SelectItem>
          </SelectContent>
        </Select>
      </div>
      <p className="text-xs text-muted-foreground">
        {comparisonAxis === "fiscalYear" ? kpi?.comparison?.fiscalYearLabel : "実績・オンハンド（予約＋実績）・月末の着地予測を比較します。当月以降のオンハンドは予約分を含みます。"}
        {axisActualDays === 0
          ? " この期間の実績は未登録です。"
          : axisMissingDays > 0
            ? ` 実績の無い${axisMissingDays}日は稼働率・REV-Per の分母から除いています（売上の予算比は低めに出ます）。`
            : ""}
      </p>
      {calendarError && <ErrorState message={calendarError} onRetry={reloadCalendar} />}

      {loading ? (
        <Skeleton className="h-64 w-full" />
      ) : kpi ? (
        <Card>
          <CardContent className="p-0 pt-2 pb-2">
            <DataTableViewport label="KPI進捗の表" bounded>
              <table className="w-full min-w-[1040px] text-xs border-collapse [&_th]:px-3 [&_th]:py-2 [&_th]:whitespace-nowrap [&_td]:px-3 [&_td]:py-2.5 [&_td]:whitespace-nowrap">
                <thead>
                  <tr className="border-b">
                    <th rowSpan={2} scope="col">指標</th>
                    <th colSpan={3} scope="colgroup">{comparisonAxis === "fiscalYear" ? "年度累計" : "本日まで"}</th>
                    <th colSpan={3} scope="colgroup">オンハンド</th>
                    <th colSpan={3} scope="colgroup">着地予測</th>
                  </tr>
                  <tr className="border-b">
                    <th className="text-center py-1.5 px-2 font-medium border-r">
                      {comparisonAxis === "fiscalYear" ? "年度累計実績" : "当月実績"}
                    </th>
                    <th className="text-center py-1.5 px-2 font-medium border-r">
                      予算進捗率
                    </th>
                    <th className="text-center py-1.5 px-2 font-medium border-r">
                      前年進捗率
                    </th>
                    <th scope="col">当月予約＋実績</th><th scope="col">予算進捗率</th><th scope="col">対前年</th>
                    <th className="text-center py-1.5 px-2 font-medium border-r">着地予測</th>
                    <th className="text-center py-1.5 px-2 font-medium border-r">対予算予測</th>
                    <th className="text-center py-1.5 px-2 font-medium">対前年予測</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleKpiRows.map((row) => (
                    <tr key={row.label} className="border-b hover:bg-muted/20">
                      <td className="py-1.5 px-2 font-medium border-r bg-muted/10">{row.label}</td>
                      <td className="text-right py-1.5 px-2 font-semibold border-r">{row.actual}</td>
                      <td className={`text-right py-1.5 px-2 border-r ${row.budgetNegative ? "text-[color:var(--negative)]" : ""}`}>
                        {row.budgetRatio}
                      </td>
                      <td className={`text-right py-1.5 px-2 border-r ${row.lastYearNegative ? "text-[color:var(--negative)]" : ""}`}>
                        {row.lastYearRatio}
                      </td>
                      <td className="text-right font-semibold border-r">{onHandValue(row.key)}</td>
                      <td className="text-right border-r">{onHandRatio(row.key)}</td>
                      <td className="text-right border-r">{onHandRatio(row.key, true)}</td>
                      <td className="text-right py-1.5 px-2 border-r font-semibold">
                        {comparisonAxis === "fiscalYear" ? "—" : row.aiPrediction}
                      </td>
                      <td className={`text-right py-1.5 px-2 border-r ${row.aiBudgetNegative ? "text-[color:var(--negative)]" : ""}`}>
                        {comparisonAxis === "fiscalYear" ? "—" : row.aiBudgetRatio}
                      </td>
                      <td className={`text-right py-1.5 px-2 ${row.aiLastYearNegative ? "text-[color:var(--negative)]" : ""}`}>
                        {comparisonAxis === "fiscalYear" ? "—" : row.aiLastYearRatio}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </DataTableViewport>
          </CardContent>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground">データがありません。</p>
      )}

      <p className="text-xs text-muted-foreground">未取得は予約情報が不足している項目です。「—」は比較値がありません。年度累計には月単位の予約・予測を混在させません。</p>
      <div className="flex flex-wrap items-center gap-3 border-t pt-5">
        <h3 className="text-base font-semibold">月別推移</h3>
        <LabeledMonthPicker id="kpi-trend-start" label="開始月" value={trendPeriod} onChange={setTrendPeriod} />
        <Label htmlFor="kpi-month-span">表示期間</Label>
        <Select value={monthSpan} onValueChange={setMonthSpan}>
          <SelectTrigger id="kpi-month-span" className="w-28"><SelectValue /></SelectTrigger>
          <SelectContent>{MONTH_SPAN_OPTIONS.filter(o => o.value !== "1").map(o => <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>)}</SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">過去月は実績、当月以降は予約＋実績です。予約情報のない項目は未取得と表示します。</p>
      </div>
      {/* 複数月表示（F-DASH-01）: 指標×月の実績マトリクス */}
      {Number(monthSpan) > 1 && (
        <Card>
          <CardHeader className="pb-1">
            <CardTitle className="text-sm font-medium">
              月別実績・予約推移（{trend.year}年{trend.month}月から{monthSpan}か月）
            </CardTitle>
          </CardHeader>
          <CardContent className="pt-2">
            {spanLoading || trendLoading ? (
              <Skeleton className="h-40 w-full" />
            ) : spanError || trendError ? (
              <ErrorState message={spanError ?? trendError!} onRetry={() => { retrySpan(); void reloadTrend() }} />
            ) : multiMonthTable ? (
              <DataTableViewport label="月別推移の表" className="month-trend-grid">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="border-b bg-muted/30">
                      <th className="text-center py-1.5 px-2 font-medium border-r whitespace-nowrap">指標</th>
                      {multiMonthTable.columns.map((col) => (
                        <th
                          key={col.key}
                          className="text-center py-1.5 px-2 font-medium border-r whitespace-nowrap"
                        >
                          {col.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {multiMonthTable.rows.map((row) => (
                      <tr key={row.key} className="border-b hover:bg-muted/20">
                        <td className="py-1.5 px-2 font-medium border-r bg-muted/10 whitespace-nowrap">
                          {row.label}
                        </td>
                        {row.values.map((value, i) => (
                          <td
                            key={multiMonthTable.columns[i].key}
                            className="text-right py-1.5 px-2 border-r whitespace-nowrap"
                          >
                            {value}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </DataTableViewport>
            ) : (
              <p className="text-sm text-muted-foreground">
                月別データを取得できませんでした。表示月数を変更して再度お試しください。
              </p>
            )}
          </CardContent>
        </Card>
      )}
    </div>
  )
}
