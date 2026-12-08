"use client"

import { PageHeading } from "@/components/page-heading"

// レポートタブ（U-4 / F-REP-01・F-REP-02）
// GET /api/v1/reports/monthly?format=pdf|excel を呼び、返ってきたバイナリを
// ブラウザのダウンロードとして保存する。架空の「最近のレポート」「定期レポート設定」
// 「クイックレポート」は実体が無いため撤去した。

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

type ReportFormat = "pdf" | "excel"

/**
 * レポート種別。月次のみバックエンド（reportsService）が実装済みで、
 * それ以外は器も無いため「準備中」として選択できないようにする。
 */
const REPORT_TYPES = [
  { value: "monthly", label: "月次レポート", available: true },
  { value: "quarterly", label: "四半期レポート", available: false },
  { value: "annual", label: "年次レポート", available: false },
  { value: "custom", label: "カスタムレポート", available: false },
] as const

const REPORT_FORMATS: Array<{ value: ReportFormat; label: string; extension: string }> = [
  { value: "pdf", label: "PDF", extension: "pdf" },
  { value: "excel", label: "Excel", extension: "xlsx" },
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

  const [reportType, setReportType] = useState<string>("monthly")
  const [reportFormat, setReportFormat] = useState<ReportFormat>("pdf")
  const [downloading, setDownloading] = useState(false)

  const selectedType = REPORT_TYPES.find((t) => t.value === reportType) ?? REPORT_TYPES[0]
  const demo = isDemoModeEnabled()
  const canDownload = hotelId != null && selectedType.available && !demo
  const { data: preview, loading: previewLoading, error: previewError, reload: reloadPreview } = useApiQuery(
    hotelId ? () => api.dashboardKpi(hotelId, year, month) : null,
    [hotelId, year, month], "レポートのプレビューを取得できませんでした",
  )

  const handleDownload = async () => {
    if (!hotelId || !canDownload) return
    setDownloading(true)
    try {
      const { blob, filename } = await api.monthlyReport(hotelId, year, month, reportFormat)
      const extension =
        REPORT_FORMATS.find((f) => f.value === reportFormat)?.extension ?? reportFormat
      const fallbackName = `月次レポート_${hotel?.name ?? "hotel"}_${year}-${String(month).padStart(2, "0")}.${extension}`
      saveBlob(blob, filename ?? fallbackName)
      toast.success("レポートをダウンロードしました", {
        description: `${monthLabel(year, month)}の月次レポート（${reportFormat === "pdf" ? "PDF" : "Excel"}）`,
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
      <PageHeading title="レポート" description="対象月の実績・予算・日別明細を、PDFまたはExcelで出力します。" />

      <Card>
        <CardContent className="px-5 py-1 sm:px-6">
          <div className="flex flex-wrap items-end gap-x-6 gap-y-5">
            <div className="flex w-full flex-col items-start gap-2 sm:w-auto">
              <Label htmlFor="report-type" className="text-xs whitespace-nowrap">
                レポートタイプ
              </Label>
              <Select value={reportType} onValueChange={setReportType}>
                <SelectTrigger id="report-type" className="h-10 w-full text-sm sm:w-44">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {REPORT_TYPES.map((type) => (
                    <SelectItem key={type.value} value={type.value} disabled={!type.available}>
                      {type.label}
                      {!type.available && "（準備中）"}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <LabeledMonthPicker
              stacked
              id="report-period"
              label="対象期間"
              value={periodMonth}
              onChange={setPeriodMonth}
            />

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

          {demo && <p id="report-download-note" className="mt-4 border-t pt-3 text-sm text-muted-foreground">デモでは画面プレビューをご覧いただけます。PDF・Excelのダウンロードは、実データを接続した環境で利用できます。</p>}
          {!selectedType.available && (
            <p className="mt-2 border-t pt-2 text-xs text-muted-foreground">
              {selectedType.label}は準備中です。現在出力できるのは月次レポートのみです。
            </p>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle>月次報告フォーム案</CardTitle><p className="text-sm text-muted-foreground">施設ごとの定型書式を決めるための画面プレビューです。PDF・Excelの出力書式とは異なります。</p></CardHeader>
        <CardContent className="space-y-5">
          <p className="text-sm font-medium">{hotel?.name ?? "所属ホテル"} ／ {monthLabel(year, month)}</p>
          {previewLoading ? <p role="status">読み込んでいます…</p> : previewError ? <ErrorState message={previewError} onRetry={reloadPreview} /> : preview && <>
            <section><h3 className="mb-3 font-semibold">1. 実績と見通し</h3>
              <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">{[["室料売上", formatYen(preview.summary.roomRevenue)], ["ADR",formatYen(preview.summary.adr)], ["稼働率",formatPercent(preview.summary.occupancyRate)], ["着地予測売上",formatYen(preview.simulation?.projectedRevenue)]].map(([label,value]) => <div key={label} className="border-l pl-3"><dt className="text-xs text-muted-foreground">{label}</dt><dd className="mt-2 text-lg font-semibold tabular-nums">{label !== "着地予測売上" && preview.summary.actualDays === 0 ? "未登録" : value}</dd></div>)}</dl>
            </section>
            <section className="border-t pt-4"><h3 className="font-semibold">2. 数値から分かること</h3><p className="mt-2 text-sm leading-relaxed">{preview.summary.actualDays > 0 ? `実績は${preview.summary.actualDays}日分です。` : "この月の実績はまだ登録されていません。"}{preview.summary.actualDays > 0 && preview.comparison?.cumulative.budgetRevenueRatio != null ? ` 月間の売上予算に対する到達率は${formatPercent(preview.comparison.cumulative.budgetRevenueRatio)}です。` : " 予算との比較は実績と予算が揃うと表示されます。"} 予約の入り方と残り日数を合わせて判断してください。</p><p className="mt-2 text-xs text-muted-foreground">集計値に基づく説明です。生成AIによる分析文章ではありません。</p></section>
            <section className="border-t pt-4"><h3 className="font-semibold">3. 次月の対応事項</h3><p className="mt-2 text-sm text-muted-foreground">施設とのヒアリングで、価格対応・販促施策・担当者・期限の記載方法を確定します。</p></section>
          </>}
        </CardContent>
      </Card>

      {/* 出力内容の説明（実装済みの範囲のみを記載する） */}
      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base font-medium">月次レポートの内容</CardTitle>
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
            <span className="text-xs text-muted-foreground">
              {monthLabel(year, month)}・{hotel?.name ?? "所属ホテル"}
            </span>
          </div>
          <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
            <li>月間サマリー（室料売上・販売室数・ADR・稼働率・REV-Per・宿泊人数）</li>
            <li>月次予算および前年実績との比較</li>
            <li>日別明細（稼働率・ADR・室料売上・週末区分）</li>
          </ul>
        </CardContent>
      </Card>
    </div>
  )
}
