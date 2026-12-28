"use client"

// 競合価格分析（U-15 で analysis-tab.tsx から分割）。
// GET /analysis/competitor の実データ。代表値は中央値（C-9 / U-13）。

import { useCallback, useEffect, useMemo, useState } from "react"
import { AlertTriangle } from "lucide-react"
import { XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, BarChart, Bar, Cell } from "recharts"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorCard } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useTargetPeriod, type AnalysisSectionProps } from "@/components/analysis/section-props"
import { api, ApiClientError, type CompetitorAnalysis } from "@/lib/api"
import { periodRate } from "@/lib/competitor-meal"
import { monthRange, parseMonthStr } from "@/lib/date"

export function CompetitorAnalysisSection(props: AnalysisSectionProps & { guests?: number | null; onGuestChange?: (n: number) => void }) {
  const { hotelId } = useAuth()
  const { targetPeriod } = useTargetPeriod(props)

  const [roomOnly, setRoomOnly] = useState(false)
  const [horizon, setHorizon] = useState(false)
  const competitorRange = useMemo(() => {
    if (horizon) {
      const jst = Date.now() + 9 * 3600000
      const day = (n: number) => new Date(jst + n * 86400000).toISOString().slice(0,10)
      return { startDate: day(1), endDate: day(90) }
    }
    const { year, month } = parseMonthStr(targetPeriod)
    return monthRange(year, month)
  }, [targetPeriod, horizon])

  const [raw, setCompetitorAnalysis] = useState<CompetitorAnalysis | null>(null)
  const [choice, setChoice] = useState<number | null>(null)
  const guests = props.guests ?? choice ?? ([1, 2, 3].find(n =>
    raw?.competitors.some(c => (n === 2 && (c.breakfastReference?.length || c.availabilityNotes?.length)) || (c.byOccupancy?.[n]?.sampleSize ?? (n === 1 ? c.sampleSize : 0)) > 0)
  ) ?? 1)
  const competitorAnalysis = raw?.hotelId === hotelId && raw?.startDate === competitorRange.startDate &&
    raw?.endDate === competitorRange.endDate && raw ? {
      ...raw,
      competitors: raw.competitors.map(c => periodRate(c, guests, roomOnly)),
    } : null
  const [competitorAnalysisLoading, setCompetitorAnalysisLoading] = useState(true)
  const [competitorAnalysisError, setCompetitorAnalysisError] = useState<string | null>(null)

  const loadCompetitorAnalysis = useCallback(async () => {
    if (!hotelId) return
    setCompetitorAnalysisLoading(true)
    setCompetitorAnalysisError(null)
    try {
      const result = await api.competitorAnalysis(hotelId, competitorRange.startDate, competitorRange.endDate)
      setCompetitorAnalysis(result)
    } catch (err) {
      setCompetitorAnalysisError(err instanceof ApiClientError ? err.message : "競合分析データの取得に失敗しました")
    } finally {
      setCompetitorAnalysisLoading(false)
    }
  }, [hotelId, competitorRange])

  useEffect(() => {
    loadCompetitorAnalysis()
  }, [loadCompetitorAnalysis])

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="font-semibold">期間集計</h3>
        <button type="button" className="rounded-md border px-3 py-1.5 text-sm hover:bg-muted" aria-pressed={horizon}
          onClick={() => setHorizon(v => !v)}>{horizon ? "月別に戻る" : "明日から90日間"}</button>
        <button type="button" className="text-sm underline" onClick={loadCompetitorAnalysis}>集計を更新</button>
        <label className="text-sm">利用人数
          <select className="ml-2 rounded-md border bg-background px-3 py-1.5" value={guests}
            onChange={e => (props.onGuestChange ?? setChoice)(Number(e.target.value))}>
            {[1, 2, 3].map(n => <option key={n} value={n}>{n}名利用</option>)}
          </select>
        </label>
        {guests === 2 && competitorAnalysis?.competitors.some(c => c.breakfastReference?.length) && (
          <label className="text-sm">食事条件
            <select className="ml-2 rounded-md border bg-background px-3 py-1.5" value={roomOnly ? "room" : "auto"}
              onChange={e => setRoomOnly(e.target.value === "room")}>
              <option value="auto">施設別（素泊まり優先）</option>
              <option value="room">素泊まりのみ</option>
            </select>
          </label>
        )}
        <span className="text-xs text-muted-foreground">1室あたりの合計料金。未取得・満室・再確認が必要な料金と、本日以降の宿泊で取得から48時間を超えた料金は除外します。</span>
      </div>
      <Alert className="bg-warning/10 border-warning/30">
        <AlertTriangle className="h-4 w-4 text-warning" />
        <AlertTitle className="text-sm font-semibold text-warning">データ取り扱いに関する注意事項</AlertTitle>
        <AlertDescription className="text-xs text-warning/90 mt-1 space-y-1">
          <p>• 競合データは参考値であり、実際の価格設定には複数の要因（立地、設備、サービス品質等）を総合的に考慮してください。</p>
          <p>• 対象期間: {competitorRange.startDate} 〜 {competitorRange.endDate}{horizon ? "（明日から90日間）" : "（選択月）"}</p>
        </AlertDescription>
      </Alert>

      {competitorAnalysisLoading ? (
        <Card>
          <CardContent className="py-8">
            <Skeleton className="h-64 w-full" />
          </CardContent>
        </Card>
      ) : competitorAnalysisError ? (
        <ErrorCard message={competitorAnalysisError} onRetry={loadCompetitorAnalysis} />
      ) : !competitorAnalysis || competitorAnalysis.competitors.length === 0 ? (
        <Card>
          <CardContent className="py-8 text-center text-sm text-muted-foreground">
            対象期間の競合データが登録されていません。
          </CardContent>
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
            <Card>
              <CardContent className="py-2.5 px-3">
                <p className="text-xs font-medium text-muted-foreground mb-1">競合ホテル数</p>
                <div className="text-lg font-semibold mb-0.5">{competitorAnalysis.competitors.length}件</div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-2.5 px-3">
                <p className="text-xs font-medium text-muted-foreground mb-1">競合価格水準（素泊まりの中央値）</p>
                <div className="text-lg font-semibold mb-0.5">
                  {(() => {
                    const medians = competitorAnalysis.competitors
                      .filter(c => !c.breakfast)
                      .map((c) => c.medianPrice)
                      .filter((v): v is number => v != null)
                      .sort((a, b) => a - b)
                    if (medians.length === 0) return "-"
                    const mid = Math.floor(medians.length / 2)
                    const overall =
                      medians.length % 2 === 0 ? (medians[mid - 1] + medians[mid]) / 2 : medians[mid]
                    return `¥${Math.round(overall).toLocaleString()}`
                  })()}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="py-2.5 px-3">
                <p className="text-xs font-medium text-muted-foreground mb-1">対象期間</p>
                <div className="text-sm font-semibold mb-0.5">
                  {competitorAnalysis.startDate} 〜 {competitorAnalysis.endDate}
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium">競合ホテル別の価格水準（中央値）</CardTitle>
              <p className="text-xs text-muted-foreground mt-1">対象期間中の{guests}名料金の中央値</p>
              {competitorAnalysis.competitors.some(c => c.breakfast) && (
                <p className="text-sm">
                  <span className="text-blue-600 dark:text-blue-400">■ 素泊まり</span>　<span className="text-teal-700 dark:text-teal-400">■ 朝食付き</span>
                  <br />期間中に素泊まりを取得できなかった施設は朝食付きの販売価格を表示します。朝食付きは全体の中央値と価格提案から除外します。
                </p>
              )}
            </CardHeader>
            <CardContent className="pt-0">
              <ResponsiveContainer width="100%" height={280}>
                <BarChart
                  data={competitorAnalysis.competitors}
                  margin={{ top: 5, right: 30, left: 20, bottom: 5 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="currentColor" opacity={0.1} />
                  <XAxis dataKey="name" tick={{ fontSize: 11 }} stroke="currentColor" opacity={0.5} />
                  <YAxis
                    tick={{ fontSize: 11 }}
                    stroke="currentColor"
                    opacity={0.5}
                    tickFormatter={(value) => `¥${(value / 1000).toFixed(0)}k`}
                  />
                  <Tooltip
                    content={({ active, payload }) => {
                      if (active && payload && payload.length) {
                        const value = payload[0].value as number
                        return (
                          <div className="bg-background border border-border rounded-lg shadow-lg p-3">
                            <p className="text-sm font-medium mb-2">{payload[0].payload.name}（{payload[0].payload.breakfast ? "朝食付き" : "素泊まり"}）</p>
                            <p className="text-xs">価格水準（中央値）: ¥{value.toLocaleString()}</p>
                          </div>
                        )
                      }
                      return null
                    }}
                  />
                  <Bar dataKey="medianPrice" fill="#2563eb" radius={[4, 4, 0, 0]} name="価格水準（中央値）">
                    {competitorAnalysis.competitors.map(c => <Cell key={c.id} fill={c.breakfast ? "#0d9488" : "#2563eb"} />)}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-base font-medium">競合ホテル一覧</CardTitle>
            </CardHeader>
            <CardContent className="pt-0">
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b">
                      <th className="text-left py-2 px-2 font-medium">ホテル名</th>
                      <th className="text-left py-2 px-2 font-medium">カテゴリ</th>
                      <th className="text-left py-2 px-2 font-medium">食事条件</th>
                      <th className="text-right py-2 px-2 font-medium">サンプル数</th>
                      <th className="text-right py-2 px-2 font-medium">最低価格</th>
                      <th className="text-right py-2 px-2 font-medium">最高価格</th>
                      <th className="text-right py-2 px-2 font-medium">価格水準（中央値）</th>
                    </tr>
                  </thead>
                  <tbody>
                    {competitorAnalysis.competitors.map((c) => (
                      <tr key={c.id} className="border-b hover:bg-muted/50">
                        <td className="py-2 px-2 font-medium">{c.name}
                          <div className="text-xs text-muted-foreground">
                            {c.lastObservedAt ? "最終取得 " + new Date(c.lastObservedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : "未取得"}
                          </div>
                          {!!c.unverified && <div className="text-xs text-amber-600">素泊まり未確認（集計対象外） {c.unverified}日</div>}
                          {!!c.stale && <div className="text-xs text-amber-600">素泊まり期限切れ {c.stale}日</div>}
                        </td>
                        <td className="py-2 px-2">{c.category ?? "-"}</td>
                        <td className="py-2 px-2 whitespace-nowrap">{c.breakfast ? <strong className="text-teal-700 dark:text-teal-400">朝食付き</strong> : c.sampleSize ? "素泊まり" : "-"}</td>
                        <td className="text-right py-2 px-2">{horizon ? c.sampleSize + " / 90日" : c.sampleSize + "件"}</td>
                        <td className="text-right py-2 px-2">{c.minPrice != null ? `¥${c.minPrice.toLocaleString()}` : "-"}</td>
                        <td className="text-right py-2 px-2">{c.maxPrice != null ? `¥${c.maxPrice.toLocaleString()}` : "-"}</td>
                        <td className="text-right py-2 px-2 font-medium">
                          {c.medianPrice != null ? `¥${c.medianPrice.toLocaleString()}` : "-"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </CardContent>
          </Card>
          {guests === 2 && competitorAnalysis.competitors.map(c => c.breakfastReference?.length || c.availabilityNotes?.length ? (
            <Card key={c.id}>
              <CardHeader><CardTitle className="text-sm">日別料金（朝食付き・2名）{horizon && "　" + (c.breakfastReference ?? []).filter(r => !r.stale).length + " / 90日"}</CardTitle></CardHeader>
              <CardContent className="space-y-2 text-sm">
                <p>{c.name} ・ 1室1泊の表示総額</p>
                <p className="text-xs text-muted-foreground">{c.breakfast ? "施設別の集計に表示中。" : "施設別の集計対象外。"}朝食付きは価格提案には使用しません。</p>
                {!!c.availabilityNotes?.length && (
                  <details className="rounded-md bg-muted p-3 text-xs">
                    <summary className="cursor-pointer">
                      公式で休館 {c.availabilityNotes.filter(n => n.status === "closed").length}日 ・ 公式で満室 {c.availabilityNotes.filter(n => n.status === "soldOut").length}日
                      {horizon && " ・ 未確認 " + (90 - c.availabilityNotes.length - (c.breakfastReference ?? []).filter(r => !r.stale).length) + "日"}
                    </summary>
                    <p className="my-2">公式予約サイトの確認時点の状況です。他の販売先には空室がある場合があります。</p>
                    {c.availabilityNotes.map(n => (
                      <p className="py-1" key={n.date}>{n.date} ・ {n.status === "closed" ? "休館" : "満室"} ・ {new Date(n.observedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })} 確認（日本時間）</p>
                    ))}
                  </details>
                )}
                <div className="max-h-80 overflow-y-auto space-y-2" tabIndex={0} aria-label={c.name + " 朝食付き参考料金"}>
                {c.breakfastReference?.map(r => (
                  <div key={r.date} className="flex flex-wrap items-center justify-between gap-2 border-t pt-2">
                    <span>{r.date} ・ {r.source === "jtb-breakfast" ? "JTB" : r.source === "rakuten-breakfast" ? "楽天トラベル" : r.source === "jalan-breakfast" ? "じゃらん" : "公式サイト（通常価格）"}</span>
                    <span className="text-xs text-muted-foreground">{new Date(r.observedAt).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" })} 取得（日本時間）</span>
                    <strong>{r.stale ? "期限切れ" : "¥" + r.price.toLocaleString("ja-JP")}</strong>
                  </div>
                ))}
                </div>
              </CardContent>
            </Card>
          ) : null)}
        </>
      )}
    </div>
  )
}
