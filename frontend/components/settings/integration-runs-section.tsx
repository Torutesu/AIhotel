"use client"

// 受信の記録（#141・#144 — P0-2）。管理者・マネージャー・運営。
// 取得 PC から最後にデータが届いた日時、PC からの実行の報告、受け口での取り込みの成功・失敗を新しい順に出す。
// 一定時間届いていなければ、ここに警告を出す（同じ内容はダッシュボードのアラートと、運用担当への通知にも出る）。

import { Activity, AlertTriangle } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, type IntegrationRunStatus, type IntegrationRunsView } from "@/lib/api"

const KIND_LABELS: Record<IntegrationRunsView["runs"][number]["kind"], string> = {
  reservations: "予約明細",
  "site-controller-rates": "TLリンカーン料金ランク",
  "reservation-stage": "予約履歴の分割受信・確定",
  recompute: "受信後の再計算",
  otb: "予約数（OTB）",
  "daily-data": "日次実績",
  "daily-room-data": "部屋タイプ別の日次実績",
  "room-closures": "販売停止（故障部屋）",
  groups: "団体",
  "ota-promotions": "OTA 販促",
  "competitor-prices": "競合価格",
  "booking-curve": "過去の予約積上",
  "ota-channel-data": "チャネル別の日次実績",
  "review-scores": "口コミ評価点",
  "agent-report": "DGAP の実行報告",
  "dgap-logon": "DGAP のWindowsログオン監視",
}

const STATUS_LABELS: Record<IntegrationRunStatus, string> = { SUCCEEDED: "成功", FAILED: "失敗", ABORTED: "中断" }
const STATUS_VARIANTS: Record<IntegrationRunStatus, "secondary" | "destructive" | "outline"> = {
  SUCCEEDED: "secondary",
  FAILED: "destructive",
  ABORTED: "outline",
}

const formatDateTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : "まだ届いていません"

export function IntegrationRunsSection() {
  const { hotelId } = useAuth()
  const { data, loading, error, reload } = useApiQuery<IntegrationRunsView>(
    hotelId ? () => api.integrationRuns(hotelId) : null,
    [hotelId],
    "受信の記録を取得できませんでした",
  )

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div className="space-y-1.5">
          <CardTitle className="flex items-center gap-2">
            <Activity className="h-4 w-4" aria-hidden />
            受信の記録（取得 PC から届いたデータ）
          </CardTitle>
          <CardDescription>
            連携キーで送られてきたデータと、取得 PC からの実行の報告です。記録は400日残します。
          </CardDescription>
        </div>
        <Button variant="outline" size="sm" onClick={reload} disabled={loading}>
          再読み込み
        </Button>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <Skeleton className="h-24 w-full" />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : !data || (!data.hasActiveKey && !data.latestTl && data.runs.length === 0) ? (
          <p className="text-sm text-muted-foreground">
            このホテルには有効な連携キーが無く、受信の記録もありません。取得 PC を使うときは、管理者が連携キーを発行してください。
          </p>
        ) : (
          <>
            {data.stale && (
              <div role="alert" className="flex items-start gap-2 rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden />
                <span>
                  PMSから{data.staleHours}時間以上、データが届いていません。取得 PC・回線・PMS の状態を確認してください。
                  予約・実績の数字は、最後に届いた時点（{formatDateTime(data.lastReceivedAt)}）のものです。
                </span>
              </div>
            )}

            {data.latestTl && (
              <div className="space-y-1 rounded-md border bg-muted/30 p-3 text-sm">
                <h4 className="font-medium">TL現在ランクの最新取得（全タイプ）</h4>
                <p>{data.latestTl.rateGroupCode}　宿泊日 {data.latestTl.stayFrom}〜{data.latestTl.stayTo}</p>
                <p>取得 {formatDateTime(data.latestTl.capturedAt)}　受信 {formatDateTime(data.latestTl.receivedAt)}（日本時間）</p>
                <p className="text-xs">受信ID <code className="break-all">{data.latestTl.receiptId}</code></p>
              </div>
            )}
            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <dt className="text-xs text-muted-foreground">PMSの最終受信</dt>
                <dd>{formatDateTime(data.lastReceivedAt)}</dd>
              </div>
              {(["reservations", "otb", "daily-data"] as const).map((kind) => (
                <div key={kind}>
                  <dt className="text-xs text-muted-foreground">{KIND_LABELS[kind]}</dt>
                  <dd>{formatDateTime(data.lastReceivedByKind[kind])}</dd>
                </div>
              ))}
              <div className="sm:col-span-2 lg:col-span-4">
                <dt className="text-xs text-muted-foreground">PC からの最後の報告</dt>
                <dd>
                  {data.lastReport ? (
                    <>
                      <Badge variant={STATUS_VARIANTS[data.lastReport.status]}>{STATUS_LABELS[data.lastReport.status]}</Badge>{" "}
                      {formatDateTime(data.lastReport.at)}
                      {data.lastReport.message && <span className="ml-2 text-muted-foreground">{data.lastReport.message}</span>}
                    </>
                  ) : (
                    "まだありません"
                  )}
                </dd>
              </div>
            </dl>

            {data.runs.length > 0 && (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b text-left text-xs text-muted-foreground">
                      <th className="py-2 pr-3 font-normal">受信日時</th>
                      <th className="py-2 pr-3 font-normal">種類</th>
                      <th className="py-2 pr-3 font-normal">結果</th>
                      <th className="py-2 pr-3 font-normal">行数</th>
                      <th className="py-2 pr-3 font-normal">内容</th>
                      <th className="py-2 font-normal">連携キー</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.runs.map((run) => (
                      <tr key={run.id} className="border-b align-top last:border-0">
                        <td className="py-2 pr-3 text-xs whitespace-nowrap">{formatDateTime(run.createdAt)}</td>
                        <td className="py-2 pr-3 whitespace-nowrap">
                          {KIND_LABELS[run.kind]}
                          {run.dryRun && <span className="ml-1 text-xs text-muted-foreground">（試行）</span>}
                        </td>
                        <td className="py-2 pr-3">
                          <Badge variant={STATUS_VARIANTS[run.status]}>{STATUS_LABELS[run.status]}</Badge>
                          {run.httpStatus != null && <span className="block whitespace-nowrap text-xs">HTTP {run.httpStatus}</span>}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{run.rowCount ?? "—"}</td>
                        <td className="py-2 pr-3 text-xs break-all">{run.message ?? "—"}</td>
                        <td className="py-2 text-xs">{run.integrationKeyName ?? "—"}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
