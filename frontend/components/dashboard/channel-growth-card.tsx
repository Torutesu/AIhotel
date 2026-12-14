"use client"

// 伸び率の高いサイト上位3件（ダッシュボード。設定タブ「表示設定」で表示する）。
// 予約明細の予約日で、直近7日（または14日）に入った予約の室泊数を、その前の同じ日数と比べる（GET /dashboard/channel-growth）。
// 取り消された予約は数えない。直近の室泊数が少ないサイトは伸び率がぶれるので、上位には入れない（一覧では見られる）。

import { useState } from "react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { ErrorState } from "@/components/error-state"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, type ChannelGrowthRow } from "@/lib/api"
import { formatSignedPercent, formatYen } from "@/lib/format"
import { cn } from "@/lib/utils"

const PERIODS = [7, 14] as const
const md = (date: string) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`

function Growth({ row }: { row: ChannelGrowthRow }) {
  if (row.growthRate == null) return <span className="text-xs font-medium text-primary">新規</span>
  return (
    <span
      className={cn(
        "tabular-nums font-semibold",
        row.growthRate > 0 ? "text-[color:var(--positive)]" : row.growthRate < 0 ? "text-[color:var(--negative)]" : "text-muted-foreground"
      )}
    >
      {formatSignedPercent(row.growthRate)}
    </span>
  )
}

export function ChannelGrowthCard({ hotelId }: { hotelId: string | null }) {
  const [days, setDays] = useState<(typeof PERIODS)[number]>(7)
  const [showAll, setShowAll] = useState(false)
  const { data, loading, error, reload } = useApiQuery(
    hotelId ? () => api.channelGrowth(hotelId, days) : null,
    [hotelId, days],
    "伸び率の高いサイトを取得できませんでした"
  )
  const rows = showAll ? data?.channels ?? [] : data?.top ?? []

  return (
    <Card data-testid="channel-growth-card">
      <CardHeader className="flex flex-row items-start justify-between gap-3 space-y-0 pb-2">
        <div className="space-y-1">
          <CardTitle className="text-base font-medium">伸び率の高いサイト上位3件</CardTitle>
          {data && (
            <p className="text-xs text-muted-foreground">
              予約日 {md(data.current.from)}〜{md(data.current.to)} の室泊数を、その前の {md(data.previous.from)}〜{md(data.previous.to)} と比べています（取消を除く）
            </p>
          )}
        </div>
        <div className="flex shrink-0 gap-1" role="group" aria-label="比べる日数">
          {PERIODS.map((p) => (
            <Button key={p} size="sm" variant={days === p ? "default" : "outline"} aria-pressed={days === p} onClick={() => setDays(p)}>
              {p}日
            </Button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        {error && <ErrorState message={error} onRetry={reload} />}
        {!error && loading && !data && <p className="py-4 text-sm text-muted-foreground">読み込んでいます...</p>}
        {!error && data && !data.hasReservations && (
          <p className="py-4 text-sm text-muted-foreground">予約明細がまだ届いていません。取得 PC から予約明細が届くと表示します。</p>
        )}
        {!error && data?.hasReservations && rows.length === 0 && (
          <p className="py-4 text-sm text-muted-foreground">
            この期間に比べられるだけの予約がありません（直近の室泊数が3未満のサイトは上位に入れていません）。
          </p>
        )}
        {!error && data?.hasReservations && rows.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-xs text-muted-foreground">
                  <th className="py-1.5 pr-2 text-left font-normal">{showAll ? "サイト" : "順位・サイト"}</th>
                  <th className="px-2 py-1.5 text-right font-normal">伸び率</th>
                  <th className="px-2 py-1.5 text-right font-normal">室泊数（前の期間）</th>
                  <th className="py-1.5 pl-2 text-right font-normal">室料</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row, i) => (
                  <tr key={row.channel} className="border-b last:border-0">
                    <td className="py-2 pr-2">
                      {!showAll && <span className="mr-2 text-xs text-muted-foreground">{i + 1}</span>}
                      {row.name}
                    </td>
                    <td className="px-2 py-2 text-right"><Growth row={row} /></td>
                    <td className="px-2 py-2 text-right tabular-nums">
                      {row.roomNights}<span className="text-xs text-muted-foreground">（{row.previousRoomNights}）</span>
                    </td>
                    <td className="py-2 pl-2 text-right tabular-nums">{formatYen(row.revenue)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!error && data?.hasReservations && data.channels.length > 0 && (
          <div className="mt-2 flex items-center justify-between text-xs text-muted-foreground">
            <span>
              全サイト {data.totals.roomNights} 室泊（前の期間 {data.totals.previousRoomNights}）
            </span>
            <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "上位3件に戻す" : `すべてのサイト（${data.channels.length}）を見る`}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
