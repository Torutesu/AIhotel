"use client"

import { useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { ErrorState } from "@/components/error-state"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, type PricingCalendarDay, type DaySimulation } from "@/lib/api"
import { toDateStr, startOfToday, parseDateStr, DAY_NAMES } from "@/lib/date"
import { formatYen, formatPercent } from "@/lib/format"
import { downloadCsv } from "@/lib/csv-export"
import { holidayNameOf } from "./pricing-constants"

/** Review only: no endpoint exists for publishing rates to a site controller. */
export function RankReviewSection({ hotelId, days }: { hotelId: string; days: PricingCalendarDay[] }) {
  const [drafts, setDrafts] = useState<Record<string, number>>({})
  const [selectedDate, setSelectedDate] = useState<string | null>(null)
  const { data: ranks, loading, error, reload } = useApiQuery(
    () => api.priceRanks(hotelId), [hotelId], "料金マスタを取得できませんでした",
  )
  const activeRanks = useMemo(() => (ranks ?? []).filter(r => r.isActive).sort((a,b) => a.rank-b.rank), [ranks])
  const today = toDateStr(startOfToday())
  const futureDays = days.filter(d => d.date >= today)
  const selected = futureDays.find(d => d.date === selectedDate) ?? null
  const rank = selected ? drafts[selected.date] : undefined
  const { data: simulation, loading: simLoading, error: simError, reload: retrySim } = useApiQuery<DaySimulation>(
    selected && rank != null ? () => api.daySimulation(hotelId, selected.date, rank) : null,
    [hotelId, selected?.date, rank], "ランク変更案の試算に失敗しました",
  )
  const changes = futureDays.filter(d => drafts[d.date] != null)
  const exportDraft = () => downloadCsv(`料金ランク変更案_${today}.csv`, [
    ["日付", "推奨ランク", "変更案", "状態"],
    ...changes.map(d => [d.date, d.rankLabel ?? "", activeRanks.find(r => r.rank === drafts[d.date])?.label ?? "", "未反映・確認用"]),
  ])
  return <Card>
    <CardHeader>
      <CardTitle>ランク変更案</CardTitle>
      <p className="text-sm text-muted-foreground">本日以降の日付でランクを選び、見通しを試算します。変更案はこの画面内だけに保持されます。</p>
      <p className="border-l-2 pl-3 text-sm">サイトコントローラーは未連携です。料金の保存・一括承認・外部への反映は行いません。</p>
    </CardHeader>
    <CardContent className="space-y-4">
      {error ? <ErrorState message={error} onRetry={reload} /> : <>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm" role="status">変更案 {changes.length}日分 <span className="text-muted-foreground">／基準の部屋タイプ・全人数共通のランク</span></p>
          <Button variant="outline" disabled={changes.length === 0} onClick={exportDraft}>変更案をCSVで控える</Button>
        </div>
        <div className="data-grid-scroll" role="region" aria-label="ランク変更案の表" tabIndex={0}>
          <table className="text-sm">
            <thead><tr>{["日付", "日のタイプ", "現在ランク", "推奨ランク", "変更ランク", "試算"].map(h => <th key={h} scope="col" className="text-left">{h}</th>)}</tr></thead>
            <tbody>{futureDays.map(day => {
              const date = parseDateStr(day.date)
              return <tr key={day.date} className={drafts[day.date] != null ? "bg-accent/50" : ""}>
                <th scope="row" className="text-left"><span className={holidayNameOf(date) || date.getDay() === 0 ? "text-negative" : date.getDay() === 6 ? "text-blue-700 dark:text-blue-300" : ""}>{date.getMonth()+1}/{date.getDate()}（{DAY_NAMES[date.getDay()]}）</span></th>
                <td>{day.dayType ?? "—"}</td><td className="text-muted-foreground">未連携</td><td>{day.rankLabel ?? "—"}</td>
                <td><select aria-label={`${day.date}の変更ランク`} className="min-h-11 rounded-md border bg-background px-3 text-sm" disabled={loading || !activeRanks.length} value={drafts[day.date] ?? ""} onChange={e => {
                  const value = e.target.value
                  setDrafts(old => { const next = {...old}; if(value) next[day.date] = Number(value); else delete next[day.date]; return next })
                  setSelectedDate(day.date)
                }}><option value="">変更しない</option>{activeRanks.map(r => <option key={r.id} value={r.rank}>{r.label}</option>)}</select></td>
                <td><Button variant="outline" disabled={drafts[day.date] == null} onClick={() => setSelectedDate(day.date)}>見通しを確認</Button></td>
              </tr>
            })}</tbody>
          </table>
          {!futureDays.length && <p className="p-6 text-sm">この月には変更できる日がありません。当月以降を選択してください。</p>}
        </div>
        <details className="rounded-lg border p-4"><summary className="cursor-pointer text-sm font-medium">料金マスタ（人数別料金）</summary><div className="data-grid-scroll mt-3" role="region" aria-label="人数別料金マスタ" tabIndex={0}><table className="text-sm"><thead><tr><th>ランク</th><th>1名</th><th>2名</th><th>3名</th><th>4名</th></tr></thead><tbody>{activeRanks.map(r => <tr key={r.id}><th scope="row">{r.label}</th>{[r.price1P,r.price2P,r.price3P,r.price4P].map((price,i) => <td key={i} className="text-right">{formatYen(price)}</td>)}</tr>)}</tbody></table></div></details>
        {selected && rank != null && <section aria-label="変更案の試算" className="rounded-lg border p-4 space-y-3">
          <h3 className="font-semibold">{selected.date} の変更案</h3>
          <p className="text-xs text-muted-foreground">価格弾力性に基づく試算です。確定値ではありません。実際の予約を保証するものではありません。</p>
          {simLoading ? <p role="status">試算しています…</p> : simError ? <ErrorState message={simError} onRetry={retrySim} /> : simulation?.date === selected.date && simulation.manual?.rank === rank && <div className="data-grid-scroll" role="region" aria-label="推奨と変更案の比較" tabIndex={0}><table className="text-sm"><thead><tr><th>比較</th><th>ADR</th><th>稼働率</th><th>室料売上</th><th>RevPAR</th></tr></thead><tbody>{[["推奨",simulation.base],["変更案",simulation.manual]].map(([label, value]) => { const v = value as DaySimulation["base"]; return <tr key={String(label)}><th scope="row">{String(label)}</th><td>{formatYen(v.adr)}</td><td>{formatPercent(v.occupancy)}</td><td>{formatYen(v.revenue)}</td><td>{formatYen(v.revPar)}</td></tr> })}</tbody></table></div>}
        </section>}
      </>}
    </CardContent>
  </Card>
}
