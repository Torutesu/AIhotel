"use client"

// チャネル別（#88 / GET /analysis/channels）。対象月の実績を販売チャネルごとに集計する。
// 2026-10 PDF c分析02: 表とグラフを部屋タイプ別・利用人数別と同じ見方にそろえ、前月比ではなく前年同月比を出す。
// チャネルは 100 を超えることもあるため上位10社を出し、残りは「その他」にまとめる。
// チャネル別の実績は日次実績のチャネル別（CSV・取得 PC）から。無い月は予約明細から集計する（source: reservations）。月の予約の積み上がりは予約明細から（GET /analysis/segment-curves）。

import { useMemo } from "react"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, type ChannelBreakdown, type ChannelCategoryRow } from "@/lib/api"
import { monthLabel, parseMonthStr } from "@/lib/date"
import { useTargetPeriod, type AnalysisSectionProps } from "@/components/analysis/section-props"
import {
  attachCurves,
  CompositionShareCharts,
  CompositionTable,
  SegmentMonthCurveChart,
  topWithOthers,
  type CompositionRow,
} from "@/components/analysis/composition-view"

/** 表とグラフに出すチャネルの数（c分析02「上位10社を掲示」） */
export const TOP_CHANNELS = 10

export function ChannelAnalysisSection(props: AnalysisSectionProps) {
  const { hotelId } = useAuth()
  const { targetPeriod } = useTargetPeriod(props)
  const { year, month } = parseMonthStr(targetPeriod)

  const { data, loading, error, reload } = useApiQuery<ChannelBreakdown>(
    hotelId ? () => api.channelBreakdown(hotelId, year, month) : null,
    [hotelId, year, month],
    "チャネル別の実績の取得に失敗しました",
  )
  const curves = useApiQuery(
    hotelId ? () => api.segmentCurves(hotelId, year, month, "channel") : null,
    [hotelId, year, month],
    "チャネル別の予約の積み上がりの取得に失敗しました",
  )
  const channels = useMemo(() => data?.channels ?? [], [data])
  const rows = useMemo<CompositionRow[]>(
    () =>
      topWithOthers(
        attachCurves(
          channels.map((c) => ({
          key: c.channel,
          name: c.name ?? c.channel,
          soldRooms: c.roomsSold,
          revenueRoomsSold: c.revenueRoomsSold,
          revenueForAdr: c.revenueForAdr,
          occupancy: c.occupancy,
          adr: c.adr,
          // 人数・泊数は予約データ（PMS/サイトコントローラー連携）後
          guestUnitPrice: null,
          revenue: c.revenue,
          revenueShare: c.revenueShare,
          roomsShare: c.roomsShare,
          dor: null,
          avgNights: null,
          yoy: c.revenueYoy,
          lastYearRevenue: c.lastYearRevenue,
          })),
          curves.data,
        ),
        TOP_CHANNELS,
        "社",
        true,
      ),
    [channels, curves.data],
  )

  return (
    <Card>
      <CardHeader className="pb-3">
        <CardTitle className="text-base font-medium">チャネル別（{monthLabel(year, month)}）</CardTitle>
        <p className="text-xs text-muted-foreground">
          販売チャネルごとの実績です（室料売上の多い順に上位{TOP_CHANNELS}社。11社目以降は「その他」）{data?.source === "reservations" ? "。チャネル別の日次実績が無いため予約明細から集計しています（先の日は予約済みの室数）" : ""}。
          稼働率は客室数に対するそのチャネルの販売室数の割合、前年同月比は室料売上の比較です。
        </p>
      </CardHeader>
      <CardContent className="space-y-3 pt-0">
        {loading ? (
          <Skeleton className="h-40 w-full" />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : channels.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">
            この月のチャネル別の実績はまだありません（日次実績のチャネル別か、予約明細を取り込むと表示されます）。
          </p>
        ) : (
          <>
            <CompositionShareCharts rows={rows} />
            <CompositionTable
              labelHeader="チャネル"
              rows={rows}
              testId="channel-composition-table"
              note={`全${channels.length}社。客単価・DOR・平均宿泊数は宿泊人数・泊数の入った予約データ（PMS/サイトコントローラー連携）後に表示します。`}
            />
            {data?.hasChannelMaster ? (
              <ChannelCategoryTable categories={data.categories ?? []} channels={channels} />
            ) : (
              <p className="text-xs text-muted-foreground">
                設定 → 販売チャネルで区分（OTA・リアルAGT・直販 など）と手数料率を登録すると、区分ごとの集計とネット ADR を表示します。
              </p>
            )}
            <SegmentMonthCurveChart rows={rows} title="チャネル別の月のブッキングカーブ" />
          </>
        )}
      </CardContent>
    </Card>
  )
}

const yen = (v: number | null | undefined) => (v == null ? "-" : `¥${v.toLocaleString("ja-JP")}`)

/** 区分ごとの集計とネット ADR（A-05。ネット ADR = 税抜売上 ×（1 − 手数料率）÷ 室数。売上の定義が税込みなら消費税10%を外す） */
export function ChannelCategoryTable({ categories, channels }: { categories: ChannelCategoryRow[]; channels: ChannelBreakdown["channels"] }) {
  const missingRate = channels.filter((c) => c.commissionRate == null).length
  return (
    <div className="space-y-1">
      <p className="text-sm font-medium">区分別・ネット ADR</p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[560px] text-xs" data-testid="channel-category-table">
          <thead>
            <tr className="border-b text-muted-foreground">
              <th className="px-2 py-1.5 text-left font-medium">区分</th>
              <th className="px-2 py-1.5 text-right font-medium">販売室数</th>
              <th className="px-2 py-1.5 text-right font-medium">室料売上</th>
              <th className="px-2 py-1.5 text-right font-medium">構成比</th>
              <th className="px-2 py-1.5 text-right font-medium">ADR</th>
              <th className="px-2 py-1.5 text-right font-medium">手数料控除後の売上</th>
              <th className="px-2 py-1.5 text-right font-medium">ネット ADR</th>
            </tr>
          </thead>
          <tbody>
            {categories.map((c) => (
              <tr key={c.category} className="border-b last:border-0">
                <td className="px-2 py-1.5">{c.category}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{c.roomsSold.toLocaleString("ja-JP")}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{yen(c.revenue)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{c.revenueShare}%</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{yen(c.adr)}</td>
                <td className="px-2 py-1.5 text-right tabular-nums">{yen(c.netRevenue)}</td>
                <td className="px-2 py-1.5 text-right font-medium tabular-nums">{yen(c.netAdr)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-[11px] text-muted-foreground">
        ※ 手数料控除後の売上は税抜きです（売上の定義が税込みのホテルは消費税10%を外してから手数料を引きます。入湯税・宿泊税は外しません）。
      </p>
      {missingRate > 0 && (
        <p className="text-[11px] text-muted-foreground">
          ※ 手数料率の登録が無いチャネル（{missingRate}社）は、手数料を引かずに足しています。
        </p>
      )}
    </div>
  )
}
