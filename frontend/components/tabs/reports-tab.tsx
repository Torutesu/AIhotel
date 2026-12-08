"use client"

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
import { api, ApiClientError } from "@/lib/api"
import { monthLabel } from "@/lib/date"
import { customRange, fiscalYearRange, quarterRange, rangeLabel, type ReportRange } from "@/lib/report-range"

type ReportFormat = "pdf" | "excel"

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
  const canDownload = hotelId != null && (reportType === "monthly" || range != null)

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
      toast.success("レポートをダウンロードしました", {
        description: `${periodText}の${selectedType.label}（${reportFormat === "pdf" ? "PDF" : "Excel"}）`,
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
    <div className="p-4 space-y-3">
      {/* Header */}
      <div>
        <h2 className="text-2xl font-heading font-medium tracking-tight text-balance">レポート</h2>
        <p className="text-sm text-muted-foreground mt-0.5">
          対象期間の実績・予算・前年・日別明細をPDFまたはExcelで出力します
        </p>
      </div>

      <Card>
        <CardContent className="py-3 px-4">
          <div className="flex items-end gap-3 flex-wrap">
            <div className="flex items-center gap-2">
              <Label htmlFor="report-type" className="text-xs whitespace-nowrap">
                レポートタイプ
              </Label>
              <Select value={reportType} onValueChange={(value: ReportType) => setReportType(value)}>
                <SelectTrigger id="report-type" className="h-9 w-44 text-sm">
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
              id="report-period"
              label={reportType === "custom" ? "初めの月" : "対象期間"}
              value={periodMonth}
              onChange={setPeriodMonth}
            />
            {reportType === "custom" && (
              <LabeledMonthPicker id="report-period-to" label="終わりの月" value={customTo} onChange={setCustomTo} />
            )}

            <div className="flex items-center gap-2">
              <Label htmlFor="report-format" className="text-xs whitespace-nowrap">
                出力形式
              </Label>
              <Select
                value={reportFormat}
                onValueChange={(value: ReportFormat) => setReportFormat(value)}
              >
                <SelectTrigger id="report-format" className="h-9 w-32 text-sm">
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

            <div className="ml-auto">
              <Button size="sm" onClick={handleDownload} disabled={!canDownload || downloading}>
                {downloading ? (
                  <Loader2 className="w-4 h-4 mr-2 animate-spin" aria-hidden />
                ) : (
                  <Download className="w-4 h-4 mr-2" aria-hidden />
                )}
                レポートをダウンロード
              </Button>
            </div>
          </div>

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
              <li>日別明細は Excel のみ（PDF は月別サマリー）</li>
            </ul>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
