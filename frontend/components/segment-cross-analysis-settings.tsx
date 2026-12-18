"use client"

// セグメント別クロス分析（分析タブ → セグメント別クロス分析）。
// 予約明細を、期間の泊でチャネル・地域・個人/団体・部屋タイプ・タイプグループ・マーケット・ソースに分けて
// 室泊・人泊・ADR・予約件数を出す（GET /analysis/segment-cross）。分析ごとに 個人・団体・全体 を選べ、チャネルには部屋タイプを掛け合わせられる。
// キャンセル分析は取り消された予約だけを数える。「基本分析に設定する」で、この設定を本人の分として保存する（GET/PUT /preferences/analysis）。

import { useEffect, useMemo, useState } from "react"
import { Loader2, Save } from "lucide-react"
import { toast } from "sonner"
import { Bar, BarChart, CartesianGrid, Legend, Line, LineChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Label } from "@/components/ui/label"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Switch } from "@/components/ui/switch"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group"
import { Input } from "@/components/ui/input"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, ApiClientError, type AnalysisPreference, type CrossAnalysisItem, type CrossKey, type SegmentCross } from "@/lib/api"
import { startOfTodayJst, toDateStr } from "@/lib/date"

/** 「主要チャネルまで」で出す区分の数 */
export const MAJOR_LIMIT = 10

export const CROSS_KEY_LABELS: Record<CrossKey, string> = {
  channel: "チャネル",
  region: "地域",
  segment: "個人・団体",
  roomType: "部屋タイプ",
  typeGroup: "タイプグループ",
  market: "マーケット",
  source: "ソース",
}

const OTHER_KEYS: CrossKey[] = ["market", "source", "roomType", "typeGroup"]

const item = (over: Partial<CrossAnalysisItem> = {}): CrossAnalysisItem => ({
  selection: "全体",
  showRooms: true,
  showGuests: true,
  showADR: true,
  showReservations: true,
  individualGroupTotal: "total",
  ...over,
})

/** 既定の設定（直近30日の泊）。純関数 */
export function defaultAnalysisPreference(today = startOfTodayJst()): AnalysisPreference {
  const from = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 29)
  return {
    dateFrom: toDateStr(from),
    dateTo: toDateStr(today),
    displayMode: "table",
    graphType: "total",
    channelAnalysis: item({ includeRoomType: false }),
    regionAnalysis: item(),
    groupAnalysis: item(),
    cancelAnalysis: item(),
    otherAnalysis: item({ otherKey: "market" }),
    reservationTypeView: "reservation",
    includeBatch: false,
  }
}

/** 選択肢（全体・主要チャネルまで・カスタム選択）で行を絞る（純関数）。主要は室泊の多い順に MAJOR_LIMIT 件 */
export function pickRows<T extends { key: string }>(rows: T[], selection: CrossAnalysisItem["selection"], custom: string[]): T[] {
  if (selection === "全体") return rows
  if (selection === "主要チャネルまで") {
    const keys = [...new Set(rows.map((r) => r.key))].slice(0, MAJOR_LIMIT)
    return rows.filter((r) => keys.includes(r.key))
  }
  return rows.filter((r) => custom.includes(r.key))
}

/** 日別の積み上げ（プッシングカーブ）の行（純関数）。keys の区分ごとに、期間の初日からの室数の累計 */
export function cumulativeDaily(daily: SegmentCross["daily"], keys: string[]) {
  const sums: Record<string, number> = Object.fromEntries(keys.map((k) => [k, 0]))
  return daily.map((d) => {
    for (const k of keys) sums[k] += d.values[k] ?? 0
    return { date: d.date.slice(5).replace("-", "/"), ...sums }
  })
}

const CHART_COLORS = ["var(--chart-1)", "var(--chart-2)", "var(--chart-3)", "var(--chart-4)", "var(--chart-5)", "var(--positive)", "var(--negative)", "#8884d8"]
const yen = (v: number | null) => (v == null ? "-" : `¥${v.toLocaleString("ja-JP")}`)

interface SectionProps {
  title: string
  crossKey: CrossKey
  cancelled?: boolean
  settings: CrossAnalysisItem
  onChange: (next: CrossAnalysisItem) => void
  period: { from: string; to: string }
  displayMode: AnalysisPreference["displayMode"]
  graphType: AnalysisPreference["graphType"]
  showRoomTypeToggle?: boolean
  keyOptions?: CrossKey[]
}

function AnalysisSection({ title, crossKey, cancelled, settings, onChange, period, displayMode, graphType, showRoomTypeToggle, keyOptions }: SectionProps) {
  const { hotelId } = useAuth()
  const [custom, setCustom] = useState<string[]>([])
  const includeRoomType = showRoomTypeToggle ? (settings.includeRoomType ?? false) : false
  const query = useApiQuery(
    hotelId && period.from <= period.to
      ? () => api.segmentCross(hotelId, { from: period.from, to: period.to, key: crossKey, scope: settings.individualGroupTotal, cancelled, includeRoomType })
      : null,
    [hotelId, period.from, period.to, crossKey, settings.individualGroupTotal, cancelled, includeRoomType],
    `${title}の取得に失敗しました`,
  )
  const data = query.data
  const allKeys = useMemo(() => [...new Set((data?.rows ?? []).map((r) => r.key))], [data])
  const rows = pickRows(data?.rows ?? [], settings.selection, custom)
  const shownKeys = [...new Set(rows.map((r) => r.key))]
  const id = title.replace(/\s/g, "")
  const check = (field: "showRooms" | "showGuests" | "showADR" | "showReservations", label: string) => (
    <div className="flex items-center gap-2">
      <Checkbox id={`${id}-${field}`} checked={settings[field]} onCheckedChange={(c) => onChange({ ...settings, [field]: c === true })} />
      <Label htmlFor={`${id}-${field}`} className="font-normal">
        {label}
      </Label>
    </div>
  )

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-lg font-semibold">{title}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-4">
          <span className="w-24 text-sm font-semibold">分析キー</span>
          {keyOptions ? (
            <Select value={crossKey} onValueChange={(v) => onChange({ ...settings, otherKey: v as CrossKey })}>
              <SelectTrigger className="w-48" aria-label={`${title}の分析キー`}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {keyOptions.map((k) => (
                  <SelectItem key={k} value={k}>
                    {CROSS_KEY_LABELS[k]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          ) : (
            <Input value={CROSS_KEY_LABELS[crossKey]} readOnly className="w-48" aria-label={`${title}の分析キー`} />
          )}
          <span className="text-sm font-semibold">選択肢</span>
          <Select value={settings.selection} onValueChange={(v) => onChange({ ...settings, selection: v as CrossAnalysisItem["selection"] })}>
            <SelectTrigger className="w-44" aria-label={`${title}の選択肢`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="全体">全体</SelectItem>
              <SelectItem value="主要チャネルまで">主要{MAJOR_LIMIT}件まで</SelectItem>
              <SelectItem value="カスタム選択">カスタム選択</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {settings.selection === "カスタム選択" && allKeys.length > 0 && (
          <div className="flex flex-wrap gap-3">
            {allKeys.map((k) => (
              <div key={k} className="flex items-center gap-1.5">
                <Checkbox
                  id={`${id}-custom-${k}`}
                  checked={custom.includes(k)}
                  onCheckedChange={(c) => setCustom((prev) => (c === true ? [...prev, k] : prev.filter((x) => x !== k)))}
                />
                <Label htmlFor={`${id}-custom-${k}`} className="text-xs font-normal">
                  {k}
                </Label>
              </div>
            ))}
          </div>
        )}

        <div className="flex flex-wrap items-center gap-4">
          <span className="text-sm font-semibold">表示項目</span>
          {check("showRooms", "室数")}
          {check("showGuests", "利用人数")}
          {check("showADR", "ADR")}
          {check("showReservations", "予約件数")}
        </div>

        <div className="flex flex-wrap items-center gap-4">
          <span className="text-sm font-semibold">個人・団体・全体</span>
          <RadioGroup
            value={settings.individualGroupTotal}
            onValueChange={(v) => onChange({ ...settings, individualGroupTotal: v as CrossAnalysisItem["individualGroupTotal"] })}
            className="flex flex-wrap gap-4"
          >
            {(["individual", "group", "total"] as const).map((v) => (
              <div key={v} className="flex items-center gap-2">
                <RadioGroupItem value={v} id={`${id}-${v}`} />
                <Label htmlFor={`${id}-${v}`} className="font-normal">
                  {v === "individual" ? "個人" : v === "group" ? "団体" : "全体"}
                </Label>
              </div>
            ))}
          </RadioGroup>
          {showRoomTypeToggle && (
            <div className="flex items-center gap-2">
              <Switch id={`${id}-room-type`} checked={includeRoomType} onCheckedChange={(c) => onChange({ ...settings, includeRoomType: c })} />
              <Label htmlFor={`${id}-room-type`} className="font-normal">
                部屋タイプを加える
              </Label>
            </div>
          )}
        </div>

        {query.loading ? (
          <p className="text-sm text-muted-foreground">集計中…</p>
        ) : query.error ? (
          <ErrorState message={query.error} onRetry={() => void query.reload()} />
        ) : !data ? null : data.reservations === 0 ? (
          <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
            この期間の予約明細がまだ取り込まれていません。設定タブの「予約明細から作る」で取り込むと表示されます。
          </p>
        ) : rows.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {settings.selection === "カスタム選択" ? "表示する区分を選んでください。" : "この期間・条件に当たる予約はありません。"}
          </p>
        ) : displayMode === "table" ? (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[560px] text-sm" data-testid={`cross-table-${crossKey}`}>
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-2 font-medium">{CROSS_KEY_LABELS[crossKey]}</th>
                  {includeRoomType && <th className="py-2 pr-2 font-medium">部屋タイプ</th>}
                  {settings.showRooms && <th className="py-2 pr-2 text-right font-medium">室数（室泊）</th>}
                  {settings.showRooms && <th className="py-2 pr-2 text-right font-medium">構成比</th>}
                  {settings.showGuests && <th className="py-2 pr-2 text-right font-medium">利用人数（人泊）</th>}
                  {settings.showADR && <th className="py-2 pr-2 text-right font-medium">ADR</th>}
                  {settings.showReservations && <th className="py-2 text-right font-medium">予約件数</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={`${r.key}-${r.roomType ?? ""}`} className="border-b last:border-0">
                    <td className="py-1.5 pr-2">{r.key}</td>
                    {includeRoomType && <td className="py-1.5 pr-2">{r.roomType}</td>}
                    {settings.showRooms && <td className="py-1.5 pr-2 text-right tabular-nums">{r.roomNights.toLocaleString("ja-JP")}</td>}
                    {settings.showRooms && <td className="py-1.5 pr-2 text-right tabular-nums">{r.share}%</td>}
                    {settings.showGuests && <td className="py-1.5 pr-2 text-right tabular-nums">{r.guestNights?.toLocaleString("ja-JP") ?? "-"}</td>}
                    {settings.showADR && <td className="py-1.5 pr-2 text-right tabular-nums">{yen(r.adr)}</td>}
                    {settings.showReservations && <td className="py-1.5 text-right tabular-nums">{r.reservations.toLocaleString("ja-JP")}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : graphType === "total" ? (
          <ResponsiveContainer width="100%" height={Math.max(160, shownKeys.length * 28)}>
            <BarChart data={rows.map((r) => ({ name: r.roomType ? `${r.key}／${r.roomType}` : r.key, rooms: r.roomNights }))} layout="vertical" margin={{ left: 24, right: 16 }}>
              <CartesianGrid stroke="currentColor" opacity={0.08} />
              <XAxis type="number" tickFormatter={(v) => `${v}室`} tick={{ fontSize: 10 }} />
              <YAxis type="category" dataKey="name" width={140} tick={{ fontSize: 10 }} />
              <Tooltip formatter={(v) => [`${Number(v).toLocaleString("ja-JP")}室泊`, "室数"]} />
              <Bar dataKey="rooms" name="室数" fill="var(--chart-1)" />
            </BarChart>
          </ResponsiveContainer>
        ) : (
          <ResponsiveContainer width="100%" height={240}>
            <LineChart data={cumulativeDaily(data.daily, shownKeys.slice(0, CHART_COLORS.length))} margin={{ left: 8, right: 16 }}>
              <CartesianGrid stroke="currentColor" opacity={0.08} />
              <XAxis dataKey="date" tick={{ fontSize: 10 }} />
              <YAxis tickFormatter={(v) => `${v}室`} tick={{ fontSize: 10 }} width={48} />
              <Tooltip />
              <Legend wrapperStyle={{ fontSize: 11 }} />
              {shownKeys.slice(0, CHART_COLORS.length).map((k, i) => (
                <Line key={k} type="monotone" dataKey={k} stroke={CHART_COLORS[i]} strokeWidth={2} dot={false} />
              ))}
            </LineChart>
          </ResponsiveContainer>
        )}
      </CardContent>
    </Card>
  )
}

export function SegmentCrossAnalysisSettings() {
  const { hotelId } = useAuth()
  const [settings, setSettings] = useState<AnalysisPreference>(() => defaultAnalysisPreference())
  const [saving, setSaving] = useState(false)
  // タイプ組合せ分析の表示項目（保存はしない）
  const [typeItem, setTypeItem] = useState<CrossAnalysisItem>(() => item())
  const saved = useApiQuery(hotelId ? () => api.analysisPreference(hotelId) : null, [hotelId], "分析の設定の取得に失敗しました")
  useEffect(() => {
    if (saved.data?.analysis) setSettings(saved.data.analysis)
  }, [saved.data])

  const set = <K extends keyof AnalysisPreference>(key: K) => (value: AnalysisPreference[K]) => setSettings((prev) => ({ ...prev, [key]: value }))
  const period = { from: settings.dateFrom, to: settings.dateTo }
  const periodError = !settings.dateFrom || !settings.dateTo ? "開始日と終了日を選択してください" : settings.dateFrom > settings.dateTo ? "開始日は終了日以前にしてください" : null
  const common = { period, displayMode: settings.displayMode, graphType: settings.graphType }

  const handleSave = async () => {
    if (!hotelId) return
    if (periodError) {
      toast.error(periodError)
      return
    }
    setSaving(true)
    try {
      await api.saveAnalysisPreference(hotelId, settings)
      toast.success("基本分析に設定しました", { description: "次にこの画面を開いたときも、この設定で表示します。" })
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "分析の設定の保存に失敗しました")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="space-y-6 pb-24">
      <div>
        <h2 className="text-3xl font-semibold">セグメント別クロス分析</h2>
        <p className="mt-2 text-muted-foreground">
          予約明細を期間の泊で区分ごとに集計します。室数・人数は泊ごとに数えます（室泊・人泊）。取消済みの予約はキャンセル分析だけで数えます。
        </p>
      </div>
      {saved.error && <ErrorState message={saved.error} onRetry={() => void saved.reload()} />}

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">期間設定</CardTitle>
        </CardHeader>
        <CardContent className="flex flex-wrap items-center gap-4">
          <div className="flex items-center gap-2">
            <Label htmlFor="segment-date-from" className="font-semibold">
              開始日
            </Label>
            <Input id="segment-date-from" type="date" className="w-44" value={settings.dateFrom} onChange={(e) => set("dateFrom")(e.target.value)} />
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="segment-date-to" className="font-semibold">
              終了日
            </Label>
            <Input id="segment-date-to" type="date" className="w-44" value={settings.dateTo} onChange={(e) => set("dateTo")(e.target.value)} />
          </div>
          {periodError && <p className="text-sm text-destructive">{periodError}</p>}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-lg">表示方法</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-wrap items-center gap-4">
            <span className="text-sm font-semibold">表示モード</span>
            <RadioGroup value={settings.displayMode} onValueChange={(v) => set("displayMode")(v as AnalysisPreference["displayMode"])} className="flex gap-4">
              <div className="flex items-center gap-2">
                <RadioGroupItem value="table" id="display-table" />
                <Label htmlFor="display-table" className="font-normal">
                  表で見る
                </Label>
              </div>
              <div className="flex items-center gap-2">
                <RadioGroupItem value="graph" id="display-graph" />
                <Label htmlFor="display-graph" className="font-normal">
                  グラフで見る
                </Label>
              </div>
            </RadioGroup>
          </div>
          {settings.displayMode === "graph" && (
            <div className="flex flex-wrap items-center gap-4">
              <span className="text-sm font-semibold">グラフ種類</span>
              <RadioGroup value={settings.graphType} onValueChange={(v) => set("graphType")(v as AnalysisPreference["graphType"])} className="flex gap-4">
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="total" id="graph-total" />
                  <Label htmlFor="graph-total" className="font-normal">
                    期間の合計（棒グラフ）
                  </Label>
                </div>
                <div className="flex items-center gap-2">
                  <RadioGroupItem value="daily" id="graph-daily" />
                  <Label htmlFor="graph-daily" className="font-normal">
                    日別の積み上げ折れ線（プッシングカーブ）
                  </Label>
                </div>
              </RadioGroup>
            </div>
          )}
        </CardContent>
      </Card>

      <AnalysisSection title="チャネル分析" crossKey="channel" settings={settings.channelAnalysis} onChange={set("channelAnalysis")} showRoomTypeToggle {...common} />
      <AnalysisSection title="地域別分析" crossKey="region" settings={settings.regionAnalysis} onChange={set("regionAnalysis")} {...common} />
      <AnalysisSection title="個人・団体分析" crossKey="segment" settings={settings.groupAnalysis} onChange={set("groupAnalysis")} {...common} />
      <AnalysisSection title="キャンセル分析" crossKey="channel" cancelled settings={settings.cancelAnalysis} onChange={set("cancelAnalysis")} {...common} />
      <AnalysisSection
        title="その他"
        crossKey={settings.otherAnalysis.otherKey ?? "market"}
        settings={settings.otherAnalysis}
        onChange={set("otherAnalysis")}
        keyOptions={OTHER_KEYS}
        {...common}
      />

      <Card>
        <CardHeader>
          <CardTitle className="text-lg font-semibold">タイプ組合せ分析</CardTitle>
        </CardHeader>
        <CardContent className="space-y-3">
          <RadioGroup
            value={settings.reservationTypeView}
            onValueChange={(v) => set("reservationTypeView")(v as AnalysisPreference["reservationTypeView"])}
            className="flex gap-4"
          >
            <div className="flex items-center gap-2">
              <RadioGroupItem value="reservation" id="type-reservation" />
              <Label htmlFor="type-reservation" className="font-normal">
                予約タイプ別
              </Label>
            </div>
            <div className="flex items-center gap-2">
              <RadioGroupItem value="group" id="type-group" />
              <Label htmlFor="type-group" className="font-normal">
                タイプグループ別（定員でまとめる）
              </Label>
            </div>
          </RadioGroup>
          <AnalysisSection
            title={settings.reservationTypeView === "reservation" ? "予約タイプ別" : "タイプグループ別"}
            crossKey={settings.reservationTypeView === "reservation" ? "roomType" : "typeGroup"}
            settings={typeItem}
            onChange={setTypeItem}
            {...common}
          />
        </CardContent>
      </Card>

      <div className="sticky bottom-0 border-t bg-background p-4 shadow-lg">
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p className="mr-auto text-xs text-muted-foreground">設定はあなたの分だけ保存します（ほかの人の画面は変わりません）。</p>
          <Button onClick={handleSave} size="lg" className="gap-2" disabled={saving}>
            {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
            基本分析に設定する
          </Button>
        </div>
      </div>
    </div>
  )
}
