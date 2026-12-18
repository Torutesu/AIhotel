"use client"

import { PageHeading } from "@/components/page-heading"

// レポートタブ（U-4 / F-REP-01・F-REP-02）
// 月次は GET /api/v1/reports/monthly、四半期・年次・カスタムは GET /api/v1/reports/period を呼び、
// 返ってきたバイナリをブラウザのダウンロードとして保存する。四半期・年次はホテルの年度の起算月から数える。
// 架空の「最近のレポート」「定期レポート設定」「クイックレポート」は実体が無いため撤去した。

import { useState } from "react"
import { Download, FileSpreadsheet, FileText, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { useAuth } from "@/components/auth-provider"
import { usePeriod } from "@/components/app-state-provider"
import { LabeledMonthPicker } from "@/components/month-picker"
import { api, ApiClientError, isDemoModeEnabled } from "@/lib/api"
import { useApiQuery } from "@/hooks/use-api-query"
import { ErrorState } from "@/components/error-state"
import { formatYen, formatPercent } from "@/lib/format"
import { monthLabel } from "@/lib/date"
import { trackUsage } from "@/lib/api/usage"
import { customRange, fiscalYearRange, quarterRange, rangeLabel, type ReportRange } from "@/lib/report-range"

type ReportFormat = "pdf" | "excel" | "csv"

/** レポート種別。四半期・年次・カスタムは月別サマリー＋合計（Excel は日別明細も） */
const REPORT_TYPES = [
  { value: "monthly", label: "月次レポート" },
  { value: "quarterly", label: "四半期レポート" },
  { value: "annual", label: "年次レポート" },
  { value: "custom", label: "カスタムレポート" },
] as const
type ReportType = (typeof REPORT_TYPES)[number]["value"]

const REPORT_FORMATS: Array<{ value: ReportFormat; label: string; extension: string }> = [
  { value: "pdf", label: "PDF", extension: "pdf" },
  { value: "excel", label: "Excel", extension: "xlsx" },
  { value: "csv", label: "CSV", extension: "csv" },
]

/** Blob をブラウザのダウンロードとして保存する */
function saveBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement("a")
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  URL.revokeObjectURL(url)
}

export function ReportsTab() {
  const { hotelId, hotel } = useAuth()
  // 対象年月は全タブ共有（URL の ?year=&month= と同期 — U-8）
  const { year, month, periodMonth, setPeriodMonth } = usePeriod()

  const [reportType, setReportType] = useState<ReportType>("monthly")
  const [reportFormat, setReportFormat] = useState<ReportFormat>("pdf")
  const [downloading, setDownloading] = useState(false)
  // カスタムの終わりの月（初めは共有の対象年月）
  const [customTo, setCustomTo] = useState<string>(periodMonth)

  const selectedType = REPORT_TYPES.find((t) => t.value === reportType) ?? REPORT_TYPES[0]
  const fiscalStart = hotel?.fiscalYearStartMonth ?? 4
  const custom = reportType === "custom" ? customRange(periodMonth, customTo) : null
  const range: ReportRange | null =
    reportType === "quarterly"
      ? quarterRange(year, month, fiscalStart)
      : reportType === "annual"
        ? fiscalYearRange(year, month, fiscalStart)
        : (custom?.range ?? null)
  const periodText = reportType === "monthly" ? monthLabel(year, month) : range ? rangeLabel(range) : "-"
  const demo = isDemoModeEnabled()
  const canDownload = !demo && hotelId != null && (reportType === "monthly" || range != null)
  // 月次報告フォーム案のプレビュー（対象年月の月）
  const { data: preview, loading: previewLoading, error: previewError, reload: reloadPreview } = useApiQuery(
    hotelId ? () => api.dashboardKpi(hotelId, year, month) : null,
    [hotelId, year, month], "レポートのプレビューを取得できませんでした",
  )

  const handleDownload = async () => {
    if (!hotelId || !canDownload) return
    setDownloading(true)
    try {
      const { blob, filename } =
        reportType === "monthly" || !range
          ? await api.monthlyReport(hotelId, year, month, reportFormat)
          : await api.periodReport(hotelId, range, reportFormat)
      const extension =
        REPORT_FORMATS.find((f) => f.value === reportFormat)?.extension ?? reportFormat
      const fallbackName = `${selectedType.label}_${hotel?.name ?? "hotel"}_${periodText}.${extension}`
      saveBlob(blob, filename ?? fallbackName)
      void trackUsage("report_exported", hotelId)
      toast.success("レポートをダウンロードしました", {
        description: `${periodText}の${selectedType.label}（${reportFormat === "pdf" ? "PDF" : reportFormat === "csv" ? "CSV" : "Excel"}）`,
      })
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : "レポートのダウンロードに失敗しました",
      )
    } finally {
      setDownloading(false)
    }
  }

  return (
    <div className="workspace-page workspace-page-narrow">
      <PageHeading title="レポート" description="対象期間の実績・予算・前年・日別明細を、PDF・Excel・CSVで出力します。" />

      <Card>
        <CardContent className="px-5 py-1 sm:px-6">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-5">
            <div className="flex w-full flex-col items-start gap-2 sm:w-auto">
              <Label htmlFor="report-type" className="text-xs whitespace-nowrap">
                レポートタイプ
              </Label>
              <Select value={reportType} onValueChange={(value: ReportType) => setReportType(value)}>
                <SelectTrigger id="report-type" className="h-10 w-full text-sm sm:w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REPORT_TYPES.map((type) => (
                    <SelectItem key={type.value} value={type.value}>
                      {type.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <LabeledMonthPicker
              stacked
              id="report-period"
              label={reportType === "custom" ? "初めの月" : "対象期間"}
              value={periodMonth}
              onChange={setPeriodMonth}
            />
            {reportType === "custom" && (
              <LabeledMonthPicker id="report-period-to" label="終わりの月" value={customTo} onChange={setCustomTo} />
            )}

            <div className="flex w-full flex-col items-start gap-2 sm:w-auto">
              <Label htmlFor="report-format" className="text-xs whitespace-nowrap">
                出力形式
              </Label>
              <Select
                value={reportFormat}
                onValueChange={(value: ReportFormat) => setReportFormat(value)}
              >
                <SelectTrigger id="report-format" className="h-10 w-full text-sm sm:w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REPORT_FORMATS.map((f) => (
                    <SelectItem key={f.value} value={f.value}>
                      {f.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="w-full sm:ml-auto sm:w-auto">
              <Button className="h-10 w-full sm:w-auto" aria-describedby={demo ? "report-download-note" : undefined} onClick={handleDownload} disabled={!canDownload || downloading}>
                {downloading ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden />
                ) : (
                  <Download className="w-4 h-4 mr-2" aria-hidden />
                )}
                レポートをダウンロード
              </Button>
            </div>
          </div>

          {demo && <p id="report-download-note" className="mt-4 border-t pt-3 text-sm text-muted-foreground">デモでは画面プレビューをご覧いただけます。PDF・Excel・CSVのダウンロードは、実データを接続した環境で利用できます。</p>}
          {reportType !== "monthly" && (
            <p className="mt-2 border-t pt-2 text-xs text-muted-foreground" data-testid="report-range">
              {custom?.error ? (
                <span className="text-negative">{custom.error}</span>
              ) : (
                <>
                  出力する期間: {periodText}
                  {reportType !== "custom" && `（年度の起算月 ${fiscalStart}月から数えます）`}
                </>
              )}
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>月次報告フォーム案</CardTitle><p className="text-sm text-muted-foreground">施設ごとの定型書式を決めるための画面プレビューです。PDF・Excel・CSVの出力書式とは異なります。</p></CardHeader>
        <CardContent className="space-y-5">
          <p className="text-sm font-medium">{hotel?.name ?? "所属ホテル"} ／ {monthLabel(year, month)}</p>
          {previewLoading ? <p role="status">読み込んでいます…</p> : previewError ? <ErrorState message={previewError} onRetry={reloadPreview} /> : preview && <>
            <section><h3 className="mb-3 font-semibold">1. 実績と見通し</h3>
              <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">{[["室料売上", formatYen(preview.summary.roomRevenue)], ["ADR",formatYen(preview.summary.adr)], ["稼働率",formatPercent(preview.summary.occupancyRate)], ["着地予測売上",formatYen(preview.simulation?.projectedRevenue)]].map(([label,value]) => <div key={label} className="border-l pl-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-2 text-lg font-semibold tabular-nums">{label !== "着地予測売上" && preview.summary.actualDays === 0 ? "未登録" : value}</dd></div>)}</dl>
            </section>
            <section className="border-t pt-4"><h3 className="font-semibold">2. 数値から分かること</h3><p className="mt-2 text-sm leading-relaxed">{preview.summary.actualDays > 0 ? `実績は${preview.summary.actualDays}日分です。` : "この月の実績はまだ登録されていません。"}{preview.summary.actualDays > 0 && preview.comparison?.cumulative.budgetRevenueRatio != null ? ` 月間の売上予算に対する到達率は${formatPercent(preview.comparison.cumulative.budgetRevenueRatio)}です。` : " 予算との比較は実績と予算が揃うと表示されます。"} 予約の入り方と残り日数を合わせて判断してください。</p>
              {preview.budgetBridge ? <div className="mt-4 rounded-lg border p-4">
                <h4 className="text-sm font-semibold">売上差の内訳</h4>
                <p className="mt-1 text-xs text-muted-foreground">月予算を均等に日割りし、実績登録済みの{preview.budgetBridge.days}日分（{formatYen(preview.budgetBridge.targetRevenue)}）と比較しています。</p>
                <dl className="mt-3 grid gap-2 sm:grid-cols-3">{([
                  ["日割予算との差", preview.budgetBridge.gap], ["販売室数による差", preview.budgetBridge.roomEffect], ["単価による差", preview.budgetBridge.adrEffect],
                ] as const).map(([label, amount]) => <div key={label}><dt className="text-xs text-muted-foreground">{label}</dt><dd className="font-semibold tabular-nums">{amount > 0 ? "+" : ""}{formatYen(amount)}</dd></div>)}</dl>
              </div> : <p className="mt-2 text-sm">売上差の内訳には、月間の売上・販売室数予算と、同じ日の売上・販売室数実績が必要です。</p>}<p className="mt-2 text-xs text-muted-foreground">集計値に基づく説明です。生成AIによる分析文章ではありません。</p></section>
            <section className="border-t pt-4"><h3 className="font-semibold">3. 次月の対応事項</h3><p className="mt-2 text-sm text-muted-foreground">施設とのヒアリングで、価格対応・販促施策・担当者・期限の記載方法を確定します。</p></section>
          </>}
        </CardContent>
      </Card>

      {/* 出力内容の説明（実装済みの範囲のみを記載する） */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-medium">{selectedType.label}の内容</CardTitle>
        </CardHeader>
        <CardContent className="pt-0 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <Badge variant="outline" className="gap-1.5 text-xs">
              <FileText className="h-3.5 w-3.5" aria-hidden />
              PDF
            </Badge>
            <Badge variant="outline" className="gap-1.5 text-xs">
              <FileSpreadsheet className="h-3.5 w-3.5" aria-hidden />
              Excel
            </Badge>
            <Badge variant="outline" className="text-xs">CSV</Badge>
            <span className="text-xs text-muted-foreground">
              {periodText}・{hotel?.name ?? "所属ホテル"}
            </span>
          </div>
          {reportType === "monthly" ? (
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              <li>月間サマリー（室料売上・販売室数・ADR・稼働率・REV-Per・宿泊人数）</li>
              <li>月次予算および前年実績との比較</li>
              <li>日別明細（稼働率・ADR・室料売上・週末区分）</li>
            </ul>
          ) : (
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              <li>月別サマリーと期間の合計（ADR・稼働率・REV-Per は期間の合計から出し直します）</li>
              <li>予算・前年実績との比較（期間のどこかの月に予算が無ければ、合計の予算比は出しません）</li>
              <li>日別明細は Excel・CSV（PDF は月別サマリー）</li>
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
