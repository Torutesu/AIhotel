"use client"

// 月初比較・日付比較（U-5 / F-DASH-04 / X-7）
// GET /api/v1/dashboard/kpi/comparison が返す KpiSnapshot を唯一の出所とする。
// スナップショットが未取得の月は空配列が返るため、値を生成せず空状態を表示する。
// MANAGER 以上は POST /dashboard/kpi/snapshot で当日時点のスナップショットを手動取得できる（X-7）。
// 対象年月はカードの中でも選べる（2026-10 PDF aダッシュボード02「対象年月選択」）。既定はダッシュボードの対象年月で、
// 別の月を選んだときはその月の実績（GET /dashboard/kpi の summary）を取り直して「現在」側にする。

import { useMemo, useState } from "react"
import { CalendarIcon, CameraIcon, Loader2 } from "lucide-react"
import { format } from "date-fns"
import { ja } from "date-fns/locale/ja"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Calendar } from "@/components/ui/calendar"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { DataTableViewport } from "@/components/ui/data-table-viewport"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { LabeledMonthPicker } from "@/components/month-picker"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, ApiClientError, type DashboardKpi, type KpiSnapshot } from "@/lib/api"
import { parseDateStr, parseMonthStr, toDateStr, startOfTodayJst } from "@/lib/date"
import { formatPercent, formatSignedPercent, formatYen } from "@/lib/format"
import { canManage } from "@shared/types"

interface KpiComparisonSectionProps {
  year: number
  month: number
  /** 現在の当月実績（比較の「現在」側） */
  summary: DashboardKpi["summary"] | null
}

interface ComparisonRow {
  label: string
  before: string
  current: string
  diffLabel: string
  diffRate: number | null
}

function diffLabelYen(current: number, before: number): string {
  const diff = current - before
  return `${diff >= 0 ? "+" : "-"}¥${Math.abs(Math.round(diff)).toLocaleString()}`
}

function rate(current: number | null, before: number | null): number | null {
  if (current == null || before == null || before === 0) return null
  return (current - before) / before
}

/** 現在の実績とスナップショットを並べた比較行を作る（欠損値は「-」のまま扱う） */
function buildRows(kpi: DashboardKpi["summary"], snapshot: KpiSnapshot): ComparisonRow[] {
  // 実績が1日も無い月は 0 ではなく「-」（実績ゼロと誤解させない — U-11）
  const summary = kpi.actualDays > 0 ? kpi : { ...kpi, roomRevenue: null, soldRooms: null }
  const roomsDiff = summary.soldRooms != null && snapshot.soldRooms != null ? summary.soldRooms - snapshot.soldRooms : null
  const rows: ComparisonRow[] = [
    {
      label: "室料売上",
      before: formatYen(snapshot.revenue),
      current: formatYen(summary.roomRevenue),
      diffLabel: summary.roomRevenue != null && snapshot.revenue != null ? diffLabelYen(summary.roomRevenue, snapshot.revenue) : "-",
      diffRate: rate(summary.roomRevenue, snapshot.revenue),
    },
    {
      label: "販売室数",
      before: snapshot.soldRooms != null ? `${snapshot.soldRooms.toLocaleString()}室` : "-",
      current: summary.soldRooms != null ? `${summary.soldRooms.toLocaleString()}室` : "-",
      diffLabel: roomsDiff != null ? `${roomsDiff >= 0 ? "+" : ""}${roomsDiff.toLocaleString()}室` : "-",
      diffRate: rate(summary.soldRooms, snapshot.soldRooms),
    },
    {
      label: "ADR",
      before: formatYen(snapshot.adr),
      current: formatYen(summary.adr),
      diffLabel: summary.adr != null && snapshot.adr != null ? diffLabelYen(summary.adr, snapshot.adr) : "-",
      diffRate: rate(summary.adr, snapshot.adr),
    },
    {
      label: "稼働率",
      before: formatPercent(snapshot.occupancy),
      current: formatPercent(summary.occupancyRate),
      // 稼働率の差は % 表記（format.ts の formatSignedPercent。2026-10 の画面修正で pt から % へ）
      diffLabel:
        summary.occupancyRate != null && snapshot.occupancy != null
          ? formatSignedPercent(summary.occupancyRate - snapshot.occupancy)
          : "-",
      diffRate: rate(summary.occupancyRate, snapshot.occupancy),
    },
    {
      label: "REV-Per",
      before: formatYen(snapshot.revPar),
      current: formatYen(summary.revPar),
      diffLabel: summary.revPar != null && snapshot.revPar != null ? diffLabelYen(summary.revPar, snapshot.revPar) : "-",
      diffRate: rate(summary.revPar, snapshot.revPar),
    },
  ]
  return rows
}

function ComparisonTable({ rows, beforeLabel }: { rows: ComparisonRow[]; beforeLabel: string }) {
  return (
    <DataTableViewport label="過去時点との比較表">
      <table className="w-full border-collapse text-xs">
        <thead>
          <tr className="border-b bg-muted/30">
            <th className="border-r px-2 py-1.5 text-left font-medium">指標</th>
            <th className="whitespace-nowrap border-r px-2 py-1.5 text-right font-medium">
              {beforeLabel}
            </th>
            <th className="border-r px-2 py-1.5 text-right font-medium">現在</th>
            <th className="px-2 py-1.5 text-right font-medium">増減</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.label} className="border-b hover:bg-muted/20">
              <td className="whitespace-nowrap border-r bg-muted/10 px-2 py-1.5 font-medium">
                {row.label}
              </td>
              <td className="whitespace-nowrap border-r px-2 py-1.5 text-right text-muted-foreground">
                {row.before}
              </td>
              <td className="whitespace-nowrap border-r px-2 py-1.5 text-right font-semibold">
                {row.current}
              </td>
              <td
                className={`whitespace-nowrap px-2 py-1.5 text-right ${
                  row.diffRate == null
                    ? "text-muted-foreground"
                    : row.diffRate >= 0
                      ? "text-positive"
                      : "text-negative"
                }`}
              >
                {row.diffLabel}
                {row.diffRate != null && (
                  <span className="ml-1 text-[10px]">
                    ({row.diffRate >= 0 ? "+" : ""}
                    {(row.diffRate * 100).toFixed(1)}%)
                  </span>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </DataTableViewport>
  )
}

/** スナップショット未取得の空状態 */
function SnapshotEmptyState({ detail }: { detail: string }) {
  return (
    <div className="rounded-lg border border-dashed bg-muted/30 p-3 text-xs leading-relaxed text-muted-foreground">
      <p className="font-medium text-foreground">スナップショットが未取得です</p>
      <p className="mt-1">{detail}</p>
    </div>
  )
}

export function KpiComparisonSection({ year: dashboardYear, month: dashboardMonth, summary: dashboardSummary }: KpiComparisonSectionProps) {
  const { hotelId, user } = useAuth()
  const canTakeSnapshot = canManage(user?.role)
  const [takingSnapshot, setTakingSnapshot] = useState(false)

  // カードで選んだ対象年月。ダッシュボードの対象年月が変わったら、選んだ月は捨ててそちらに合わせる
  // （PDF a01: 対象年月の変更で同期。行って戻ったときに前に選んだ月が復活しないよう、変わった時点で消す）
  const dashboardPeriod = `${dashboardYear}-${String(dashboardMonth).padStart(2, "0")}`
  const [picked, setPicked] = useState<string | null>(null)
  // 日付比較で選んだ日（別の月に移ったら選び直す）
  const [comparisonDate, setComparisonDate] = useState<Date | undefined>(undefined)
  const [syncedPeriod, setSyncedPeriod] = useState(dashboardPeriod)
  if (syncedPeriod !== dashboardPeriod) {
    setSyncedPeriod(dashboardPeriod)
    setPicked(null)
    setComparisonDate(undefined)
  }
  const targetPeriod = picked ?? dashboardPeriod
  const { year, month } = parseMonthStr(targetPeriod)
  const isDashboardMonth = targetPeriod === dashboardPeriod
  const {
    data: pickedKpi,
    loading: pickedLoading,
    error: pickedError,
    reload: reloadPicked,
  } = useApiQuery<DashboardKpi | null>(
    hotelId && !isDashboardMonth ? () => api.dashboardKpi(hotelId, year, month) : null,
    [hotelId, year, month, isDashboardMonth],
    "対象月の実績の取得に失敗しました",
  )
  const summary = isDashboardMonth ? dashboardSummary : (pickedKpi?.summary ?? null)
  // 別の月の実績の取得中・失敗は「実績なし」と見せない（ローディングとエラー＋再試行を出す）
  const summaryLoading = !isDashboardMonth && pickedLoading
  const summaryError = isDashboardMonth ? null : pickedError

  // ホテル・期間を切り替えた直後に前の条件のレスポンスが遅れて返っても使わない（#91）
  const {
    data: snapshotsData,
    loading,
    error,
    reload: load,
  } = useApiQuery<KpiSnapshot[]>(
    hotelId ? () => api.kpiComparison(hotelId, year, month) : null,
    [hotelId, year, month],
    "KPI比較データの取得に失敗しました",
  )
  const today = startOfTodayJst()
  const oldest = new Date(today)
  oldest.setDate(oldest.getDate() - 365)
  const firstDate = toDateStr(oldest)
  const lastDate = toDateStr(today)
  const snapshots = useMemo(() => (snapshotsData ?? []).filter(s => {
    const date = s.snapshotDate.slice(0, 10)
    return date >= firstDate && date <= lastDate
  }), [snapshotsData, firstDate, lastDate])

  /** 当日時点のKPIを記録し、比較表を取り直す（同日・同対象月に対して冪等 — X-7） */
  const takeSnapshot = async () => {
    if (!hotelId) return
    setTakingSnapshot(true)
    try {
      await api.createKpiSnapshot(hotelId, year, month)
      toast.success(`${year}年${month}月のスナップショットを取得しました`, {
        description: "同じ日に取り直しても記録は1件のままです。",
      })
      await load()
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : "スナップショットの取得に失敗しました",
      )
    } finally {
      setTakingSnapshot(false)
    }
  }

  /** 月初比較: 対象月に紐づく最も古いスナップショット */
  const monthStartSnapshot = snapshots[0] ?? null

  /** 日付比較: 選択した日のスナップショット。未選択なら最新のもの */
  const dateSnapshot = useMemo(() => {
    if (snapshots.length === 0) return null
    if (!comparisonDate) return snapshots[snapshots.length - 1]
    const key = toDateStr(comparisonDate)
    return snapshots.find((s) => s.snapshotDate.slice(0, 10) === key) ?? null
  }, [snapshots, comparisonDate])

  const availableDates = useMemo(
    () => snapshots.map((s) => parseDateStr(s.snapshotDate)),
    [snapshots],
  )

  return (
    <Card>
      <CardHeader className="pb-1">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle className="text-base font-medium">実績の記録比較</CardTitle>
            <p className="text-xs text-muted-foreground">
              過去365日以内の記録日と、現在の対象月の実績を比較します。予約残高は「過去の予約日との比較」で確認できます。
            </p>
          </div>
          <LabeledMonthPicker
            id="comparison-month"
            label="対象年月"
            value={targetPeriod}
            onChange={(value) => {
              setPicked(value)
              setComparisonDate(undefined)
            }}
            className="h-8 text-xs"
          />
          {canTakeSnapshot && (
            <Button
              variant="outline"
              size="sm"
              className="h-8 gap-2 text-xs"
              disabled={takingSnapshot || !hotelId}
              onClick={() => void takeSnapshot()}
            >
              {takingSnapshot ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
              ) : (
                <CameraIcon className="h-3.5 w-3.5" aria-hidden />
              )}
              現在の実績を記録
            </Button>
          )}
        </div>
        {canTakeSnapshot && (
          <p className="text-xs text-muted-foreground">
            通常は日次バッチが毎日記録します。バッチの実行前や記録が抜けた日は、ここから当日時点の
            {year}年{month}月のKPIを手動で記録できます（同じ日に何度実行しても記録は1件のままです）。
          </p>
        )}
      </CardHeader>
      <CardContent className="pt-0">
        {loading || summaryLoading ? (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <Skeleton className="h-40 w-full" />
            <Skeleton className="h-40 w-full" />
          </div>
        ) : error ? (
          <ErrorState message={error} onRetry={load} />
        ) : summaryError ? (
          <ErrorState message={summaryError} onRetry={reloadPicked} />
        ) : (
          <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium text-muted-foreground">月初比較</h3>
                {monthStartSnapshot && (
                  <span className="whitespace-nowrap text-xs text-muted-foreground">
                    vs {format(parseDateStr(monthStartSnapshot.snapshotDate), "M月d日", { locale: ja })}時点
                  </span>
                )}
              </div>
              {!summary ? (
                <SnapshotEmptyState detail="当月の実績がまだ取得できていません。" />
              ) : monthStartSnapshot ? (
                <ComparisonTable
                  rows={buildRows(summary, monthStartSnapshot)}
                  beforeLabel={`${format(parseDateStr(monthStartSnapshot.snapshotDate), "M/d", { locale: ja })}時点`}
                />
              ) : (
                <SnapshotEmptyState detail={`${year}年${month}月のKPIスナップショットがまだ記録されていません。日次バッチで蓄積されると比較できるようになります。`} />
              )}
            </div>

            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium text-muted-foreground">日付比較</h3>
                <Popover>
                  <PopoverTrigger asChild>
                    <Button
                      variant="outline"
                      size="sm"
                      className="h-7 text-xs"
                      disabled={snapshots.length === 0}
                    >
                      <CalendarIcon className="mr-1 h-3 w-3" aria-hidden />
                      {comparisonDate
                        ? format(comparisonDate, "M月d日", { locale: ja })
                        : "比較日を選択"}
                    </Button>
                  </PopoverTrigger>
                  <PopoverContent className="w-auto p-0" align="end">
                    <Calendar
                      defaultMonth={comparisonDate ?? (availableDates.at(-1) ?? today)}
                      startMonth={oldest}
                      endMonth={today}
                      mode="single"
                      locale={ja}
                      selected={comparisonDate}
                      onSelect={setComparisonDate}
                      disabled={(date) =>
                        !availableDates.some((d) => toDateStr(d) === toDateStr(date))
                      }
                      autoFocus
                    />
                  </PopoverContent>
                </Popover>
              </div>
              {!summary ? (
                <SnapshotEmptyState detail="当月の実績がまだ取得できていません。" />
              ) : snapshots.length === 0 ? (
                <SnapshotEmptyState detail={`${year}年${month}月のKPIスナップショットがまだ記録されていません。日次バッチで蓄積されると比較できるようになります。`} />
              ) : dateSnapshot ? (
                <ComparisonTable
                  rows={buildRows(summary, dateSnapshot)}
                  beforeLabel={`${format(parseDateStr(dateSnapshot.snapshotDate), "M/d", { locale: ja })}時点`}
                />
              ) : (
                <SnapshotEmptyState detail="選択した日のスナップショットはありません。カレンダーで選択できる日から選び直してください。" />
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
