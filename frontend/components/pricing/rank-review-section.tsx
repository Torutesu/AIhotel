"use client"

import { useJstDate } from "@/hooks/use-jst-date"
import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogTrigger } from "@/components/ui/dialog"
import { DataTableViewport } from "@/components/ui/data-table-viewport"
import { PasswordInput } from "@/components/ui/password-input"
import { ErrorState } from "@/components/error-state"
import { Skeleton } from "@/components/ui/skeleton"
import { useApiQuery } from "@/hooks/use-api-query"
import { useIsMobile } from "@/hooks/use-mobile"
import { useAuth } from "@/components/auth-provider"
import { useRankDrafts } from "./rank-draft-provider"
import { unusableRankDraftKeys } from "./rank-draft-cleanup"
import { api, ApiClientError, isDemoModeEnabled, type PricingCalendarDay } from "@/lib/api"
import { canManage, type RankApprovalState } from "@shared/types"
import { rankCellKey, highestDemandAlert } from "@shared/pricing"
import { parseDateStr, DAY_NAMES } from "@/lib/date"
import { formatYen } from "@/lib/format"
import { downloadCsv } from "@/lib/csv-export"
import { RankTotalComparison } from "./rank-total-comparison"
import { holidayNameOf } from "./pricing-constants"
import { trackUsage } from "@/lib/api/usage"

export function RankReviewSection({ hotelId, year, month, days }: { hotelId: string; year: number; month: number; days: PricingCalendarDay[] }) {
  const { user, hotel } = useAuth()
  const allowed = canManage(user?.role)
  const approvalAvailable = !isDemoModeEnabled() || Boolean(user?.trial)
  const mobile = useIsMobile()
  const [drafts, setDrafts] = useRankDrafts(hotelId, year, month)
  const [filter, setFilter] = useState("all")
  const [demandFilter, setDemandFilter] = useState("all")
  const [dayTypeFilter, setDayTypeFilter] = useState("all")
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [resetOpen, setResetOpen] = useState(false)
  const [password, setPassword] = useState("")
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const today = useJstDate()
  const query = useApiQuery(async () => {
    const [ranks, roomTypes, approvals, strategy] = await Promise.all([api.priceRanks(hotelId), api.roomTypes(hotelId), approvalAvailable ? api.rankApprovals(hotelId, year, month) : Promise.resolve({ hotelId, year, month, version: 0, entries: [] } as RankApprovalState), api.pricingStrategy(hotelId)])
    const types = roomTypes.filter(t => t.isActive)
    const calendars = await Promise.all(types.map(async t => ({ ...await api.pricingCalendar(hotelId, year, month, t.id), roomTypeId: t.id })))
    return { ranks: ranks.filter(r => r.isActive).sort((a, b) => a.rank - b.rank), types, calendars, approvals, strategy }
  }, [hotelId, year, month, approvalAvailable, today], "部屋タイプ別の料金情報を取得できませんでした")
  const data = query.data
  const types = useMemo(() => data?.types ?? [], [data])
  const ranks = useMemo(() => data?.ranks ?? [], [data])
  const effectiveFilter = mobile && filter === "all" ? types[0]?.id ?? "all" : filter
  const visibleTypes = types.filter(t => effectiveFilter === "all" || effectiveFilter === t.id)
  const saved = useMemo(() => new Map((data?.approvals.entries ?? []).map(e => [rankCellKey(e), e])), [data?.approvals])
  const typeDay = (date: string, id: string) => data?.calendars.find(c => c.roomTypeId === id)?.calendar.find(d => d.date === date)
  const demand = (date: string) => highestDemandAlert(visibleTypes.map(t => typeDay(date, t.id)?.demandLevel ?? null))
  const futureDays = days.filter(d => d.date >= today && (demandFilter === "all" || demand(d.date) === demandFilter) && (dayTypeFilter === "all" || d.dayType === dayTypeFilter))
  const baseline = data?.approvals.previousDay
  const previous = new Map((baseline?.entries ?? []).map(e => [rankCellKey(e), e]))
  const difference = (date: string, id: string) => {
    const key = rankCellKey({ date, roomTypeId: id }), current = saved.get(key), before = previous.get(key)
    if (!baseline || baseline.entries === null) return { changed: false, text: "前日履歴なし" }
    if (!before) return { changed: Boolean(current), text: current ? "前日未設定 → 新規承認" : "前日未設定" }
    if (!current) return { changed: false, text: `前日 ${before.label}・現在未設定` }
    const delta = current.rank - before.rank
    return { changed: delta !== 0, text: delta ? `前日 ${before.label} → ${current.label}（${delta > 0 ? "+" : ""}${delta}）` : "前日から変更なし" }
  }
  const differenceView = (date: string, id: string) => {
    const diff = difference(date, id)
    return <span className={`block text-xs ${diff.changed ? "font-medium text-blue-700 dark:text-blue-300" : "text-muted-foreground"}`}>{diff.text}</span>
  }
  const unusableDraftKeys = useMemo(
    () => unusableRankDraftKeys(drafts, saved, today, types.map(t => t.id), ranks.map(r => r.rank)),
    [drafts, saved, today, types, ranks],
  )
  const unusableDraftKeySet = useMemo(() => new Set(unusableDraftKeys), [unusableDraftKeys])
  const changes = Object.values(drafts).filter(c => !unusableDraftKeySet.has(rankCellKey(c))).sort((a, b) => rankCellKey(a).localeCompare(rankCellKey(b)))
  const hiddenCount = changes.filter(c => !visibleTypes.some(t => t.id === c.roomTypeId) || !futureDays.some(d => d.date === c.date)).length
  const label = (rank: number | undefined) => ranks.find(r => r.rank === rank)?.label ?? "—"
  const typeName = (id: string) => types.find(t => t.id === id)?.name ?? "部屋タイプを再確認してください"
  const approvedTime = (at: string) => new Date(at).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" })
  const dateLabel = (date: string) => {
    const d = parseDateStr(date)
    return <span className={holidayNameOf(d) || d.getDay() === 0 ? "text-negative" : d.getDay() === 6 ? "text-blue-700 dark:text-blue-300" : ""}>{d.getMonth() + 1}/{d.getDate()}（{DAY_NAMES[d.getDay()]}）</span>
  }
  // Drop drafts that a competing approval made redundant, and drafts whose row became impossible to edit or submit.
  useEffect(() => {
    if (!data) return
    setDrafts(previous => {
      const keysToRemove = unusableRankDraftKeys(previous, saved, today, data.types.map(t => t.id), data.ranks.map(r => r.rank))
      if (!keysToRemove.length) return previous
      const next = { ...previous }
      for (const key of keysToRemove) delete next[key]
      return next
    })
  }, [data, saved, setDrafts, today])
  const setRank = (date: string, roomTypeId: string, value: string) => {
    const key = rankCellKey({ date, roomTypeId }), rank = value === "keep" ? saved.get(rankCellKey({ date, roomTypeId }))?.rank : Number(value)
    if (rank == null) return
    setDrafts(old => {
      const next = { ...old }
      if (!value || (value !== "keep" && saved.get(key)?.rank === rank)) delete next[key]
      else next[key] = { date, roomTypeId, rank, ...(value === "keep" ? { keep: true } : {}) }
      return next
    })
    setSaveError(null)
  }
  const exportDraft = () => downloadCsv(`部屋タイプ別ランク変更案_${year}-${month}.csv`, [
    ["日付", "部屋タイプ", "承認済みランク", "変更案", "状態"],
    ...changes.map(c => [c.date, typeName(c.roomTypeId), saved.get(rankCellKey(c))?.label ?? "未設定", label(c.rank), "未承認・外部未送信"]),
  ])
  const approve = async () => {
    if (!data || !allowed || !password || saving || !changes.length) return
    setSaving(true); setSaveError(null)
    try {
      const result: RankApprovalState = await api.approveRanks({ hotelId, year, month, expectedVersion: data.approvals.version, password, changes })
      query.setData(old => old ? { ...old, approvals: result } : old)
      setDrafts({}); setPassword(""); setConfirmOpen(false)
      void trackUsage("pricing_saved", hotelId)
      toast.success(`${changes.length}件を一括承認しました`, { description: "アプリに保存しました。サイトコントローラーには送信していません。" })
    } catch (error) {
      setSaveError(error instanceof ApiClientError ? error.message : "承認に失敗しました。通信状況を確認してください")
      if (error instanceof ApiClientError && error.status === 409) {
        setConfirmOpen(false); setPassword(""); await query.reload()
      }
    } finally { setSaving(false) }
  }
  const rankSelect = (date: string, roomTypeId: string) => {
    const key = rankCellKey({ date, roomTypeId }), approved = saved.get(key), change = drafts[key]
    const selectedRank = ranks.find(r => r.rank === (change?.rank ?? approved?.rank))
    const decision = change ? (approved ? change.rank === approved.rank ? "KEEP" : change.rank > approved.rank ? "UP" : "DOWN" : "初回設定") : approved?.decision === "SET" ? "初回設定" : approved?.decision
    return <div className="space-y-1"><select aria-label={`${date} ${typeName(roomTypeId)}の変更ランク`} className={`h-11 w-full min-w-0 rounded-md border bg-background px-2 text-sm md:w-auto md:min-w-24 ${change ? "border-foreground ring-1 ring-foreground" : ""}`} disabled={!allowed || saving} value={change?.keep ? "keep" : change?.rank ?? approved?.rank ?? ""} onChange={e => setRank(date, roomTypeId, e.target.value)}>
      <option value="">{approved ? `戻す（${approved.label}）` : mobile ? "選択" : "変更なし"}</option>{approved && <option value="keep">KEEP（{approved.label}を維持）</option>}{ranks.map(r => <option key={r.id} value={r.rank}>{r.label}</option>)}
    </select>
      {decision && <span className="block text-xs text-muted-foreground">{decision} · {change ? "未承認" : "承認済み"}</span>}
      <Dialog><DialogTrigger asChild><Button variant="link" size="sm" className="h-8 px-0 text-xs" disabled={!selectedRank} aria-label={`${date} ${typeName(roomTypeId)}の人数別料金`}>人数別料金</Button></DialogTrigger><DialogContent><DialogHeader><DialogTitle>人数別料金</DialogTitle><DialogDescription>{date}・{typeName(roomTypeId)}・{selectedRank?.label}（{change ? "変更案" : "承認済み"}）</DialogDescription></DialogHeader><dl className="divide-y">{[selectedRank?.price1P, selectedRank?.price2P, selectedRank?.price3P, selectedRank?.price4P].map((price, index) => <div key={index} className="flex justify-between py-3"><dt>{index + 1}名</dt><dd className="tabular-nums">{price == null ? "未設定" : formatYen(price)}</dd></div>)}</dl><p className="text-xs text-muted-foreground">人数別料金マスタの金額です。サイトコントローラーの販売料金ではありません。</p></DialogContent></Dialog>
    </div>
  }
  const recommendation = (date: string, id: string) => data?.calendars.find(c => c.roomTypeId === id)?.calendar.find(d => d.date === date)?.rankLabel ?? "—"
  const latestApproval = data?.approvals.entries.reduce((latest, entry) => entry.approvedAt > latest ? entry.approvedAt : latest, "")

  return <section aria-label="部屋タイプ別ランク変更" className="space-y-4 py-2">
    <header className="space-y-2">
      <h2 className="text-base font-semibold">部屋タイプ別ランク変更</h2>
      <p className="text-sm text-muted-foreground">宿泊日ごとにランクを選び、まとめて承認します。</p>
      <p className="text-xs text-muted-foreground">アプリ内に保存 · 外部の販売料金には未連携。需要アラートはタイプ別、すべて表示時は最も高い水準です。</p>
      {!approvalAvailable && <p className="text-sm text-muted-foreground">運営画面では変更案の作成とCSV出力を確認できます。保存の確認は個別トライアルで行ってください。</p>}
      {!allowed && <p className="text-sm text-muted-foreground">閲覧のみです。変更・承認は管理者またはマネージャーが行えます。</p>}
    </header>

    {query.loading ? <Skeleton className="h-64" /> : query.error ? <ErrorState message={query.error} onRetry={query.reload} /> : !types.length || !ranks.length ? <p className="text-sm">設定画面で有効な部屋タイプと料金ランクを登録してください。</p> : <>
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <label className="flex min-w-0 flex-col gap-1.5 text-xs font-medium md:min-w-64">部屋タイプ
          <select aria-label="変更する部屋タイプ" className="h-11 w-full min-w-0 rounded-md border bg-background px-3 text-sm" value={effectiveFilter} onChange={e => setFilter(e.target.value)} disabled={saving}>
            {!mobile && <option value="all">すべての部屋タイプ</option>}{types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </label>
        {latestApproval && <p className="text-xs text-muted-foreground">最終承認 {approvedTime(latestApproval)}（日本時間）</p>}
      </div>
      <div className="flex flex-wrap gap-3">
        <label className="space-y-1 text-xs">需要アラート<select aria-label="需要アラートで絞り込み" className="block h-11 rounded-md border bg-background px-3 text-sm" value={demandFilter} onChange={e => setDemandFilter(e.target.value)}><option value="all">すべて</option>{["A","B","C","D","E"].map(v => <option key={v} value={v}>{v}</option>)}</select></label>
        <label className="space-y-1 text-xs">日のタイプ<select aria-label="日のタイプで絞り込み" className="block h-11 rounded-md border bg-background px-3 text-sm" value={dayTypeFilter} onChange={e => setDayTypeFilter(e.target.value)}><option value="all">すべて</option>{Array.from(new Set(days.flatMap(d => d.dayType ? [d.dayType] : []))).sort().map(v => <option key={v} value={v}>{v}</option>)}</select></label>
        <p className="self-end py-3 text-xs text-muted-foreground" role="status">{futureDays.length}日を表示</p>
      </div>
      <p className="text-xs text-muted-foreground">{baseline ? `${baseline.date} 終了時点（日本時間）` : "前日終了時点"}の承認済みランクと比較。変更は青字で表示します。未承認案は差分に含めません。</p>
      {data && <RankTotalComparison days={days} totalRooms={hotel?.totalRooms ?? 0} today={today} filter={effectiveFilter} calendars={data.calendars} ranks={ranks} approvals={data.approvals} drafts={drafts} elasticity={data.strategy.priceElasticity} />}
      <div className="flex flex-wrap items-center justify-between gap-3 border-y py-3">
        <div className="space-y-1">
          <p className="text-sm font-medium" role="status">未承認 {changes.length}件{hiddenCount > 0 ? "（表示外の変更を含む）" : ""}</p>
          <p className="text-xs text-muted-foreground">{hiddenCount > 0 ? `表示条件外の${hiddenCount}件も確認一覧に含みます。` : changes.length ? "月・画面を切り替えても変更案は保持します。" : "変更する日のランクを選んでください。"}</p>
        </div>
        <Button className="order-2 w-full md:order-3 md:w-auto" disabled={!allowed || !approvalAvailable || !changes.length || saving} onClick={() => { setPassword(""); setSaveError(null); setConfirmOpen(true) }}>一括承認（{changes.length}件）</Button>
        {changes.length > 0 && <div className="order-3 flex w-full flex-wrap gap-x-4 gap-y-1 md:order-2 md:ml-auto md:w-auto">
          <Button variant="link" className="min-h-11 px-0 text-xs" disabled={saving} onClick={exportDraft}>変更案をCSVで控える</Button>
          <Button variant="link" className="min-h-11 px-0 text-xs text-muted-foreground" disabled={saving} onClick={() => setResetOpen(true)}>この月の変更を取り消す</Button>
        </div>}
      </div>
      {saveError && !confirmOpen && <p role="alert" className="text-sm text-negative">{saveError}</p>}
      {mobile ? <div className="max-h-[64dvh] overflow-y-auto overscroll-contain rounded-md border" role="region" aria-label="部屋タイプ別ランク変更の表" tabIndex={0}>
        {!futureDays.length && <p className="p-4 text-sm text-muted-foreground">表示条件に該当する日がありません。</p>}
        <div className="divide-y">{futureDays.map(day => {
          const type = visibleTypes[0]
          if (!type) return null
          const key = rankCellKey({ date: day.date, roomTypeId: type.id }), approved = saved.get(key), change = drafts[key]
          return <article key={day.date} className="space-y-2 p-3" aria-label={`${day.date} ${type.name}`}>
            <div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">{dateLabel(day.date)}</h3>{change && <span className="rounded border px-1.5 py-0.5 text-xs">変更あり</span>}</div>
            <p className="text-xs text-muted-foreground">日のタイプ：{day.dayType ?? "未分類"} ／ 需要アラート：{demand(day.date) ?? "未取得"}</p>
            <div className="grid grid-cols-3 items-end gap-2">
              <div><p className="text-xs text-muted-foreground">承認済み</p><p className="flex h-11 items-center text-sm tabular-nums">{approved?.label ?? "未設定"}</p>{differenceView(day.date, type.id)}</div>
              <div><p className="text-xs text-muted-foreground">推奨</p><p className="flex h-11 items-center text-sm tabular-nums">{recommendation(day.date, type.id)}</p></div>
              <div><p className="mb-1 text-xs text-muted-foreground">変更ランク</p>{rankSelect(day.date, type.id)}</div>
            </div>
            {approved && <p className="break-words text-xs text-muted-foreground">承認：{approvedTime(approved.approvedAt)} · {approved.approvedBy}</p>}
          </article>
        })}</div>
        {!futureDays.length && <p className="p-4 text-sm">表示条件に該当する日がありません。対象月と絞り込み条件を確認してください。</p>}
      </div> : <>
        <p className="text-xs text-muted-foreground">横スクロールで他の部屋タイプを確認できます。枠の付いた入力欄は未承認の変更です。</p>
        <DataTableViewport label="部屋タイプ別ランク変更の表" bounded>
          <table className="text-sm" style={{ minWidth: Math.max(440, visibleTypes.length * 290 + 330) }}>
            <thead><tr><th rowSpan={2} scope="col" className="text-left">宿泊日</th><th rowSpan={2} scope="col">日のタイプ</th><th rowSpan={2} scope="col">需要アラート</th>{visibleTypes.map(t => <th key={t.id} colSpan={3} scope="colgroup">{t.name}</th>)}</tr><tr>{visibleTypes.flatMap(t => [<th key={`${t.id}-saved`} scope="col">承認済み</th>, <th key={`${t.id}-suggested`} scope="col">推奨</th>, <th key={`${t.id}-edit`} scope="col">変更ランク</th>])}</tr></thead>
            <tbody>{futureDays.map(day => <tr key={day.date}><th scope="row" className="text-left">{dateLabel(day.date)}</th><td className="whitespace-nowrap text-xs">{day.dayType ?? "未分類"}</td><td className="whitespace-nowrap text-xs">{demand(day.date) ?? "未取得"}</td>{visibleTypes.map(t => {
              const approved = saved.get(rankCellKey({ date: day.date, roomTypeId: t.id }))
              return <RankCells difference={differenceView(day.date, t.id)} changed={difference(day.date, t.id).changed} demand={typeDay(day.date, t.id)?.demandLevel ?? "未取得"} key={t.id} saved={approved?.label ?? "未設定"} detail={approved ? `${approved.approvedBy}・${approvedTime(approved.approvedAt)}（日本時間）` : "アプリでまだ承認されていません"} recommendation={recommendation(day.date, t.id)}>{rankSelect(day.date, t.id)}</RankCells>
            })}</tr>)}</tbody>
          </table>
          {!futureDays.length && <p className="p-6 text-sm">表示条件に該当する日がありません。対象月と絞り込み条件を確認してください。</p>}
        </DataTableViewport>
      </>}
      <details className="border-t pt-3"><summary className="min-h-11 cursor-pointer text-sm font-medium">料金マスタ・保存について</summary><p className="pb-3 text-xs leading-relaxed text-muted-foreground">ランクは人数共通、料金は人数別マスタに従います。未承認案はこのブラウザタブ内で一時保持し、ページを閉じると消えます。承認済みランクはサーバーに保存されますが、サイトコントローラーへは送信されません。</p><DataTableViewport label="人数別料金マスタ"><table className="text-sm"><thead><tr><th>ランク</th><th>1名</th><th>2名</th><th>3名</th><th>4名</th></tr></thead><tbody>{ranks.map(r => <tr key={r.id}><th scope="row">{r.label}</th>{[r.price1P, r.price2P, r.price3P, r.price4P].map((price, i) => <td key={i} className="text-right">{formatYen(price)}</td>)}</tr>)}</tbody></table></DataTableViewport></details>
    </>}
    <Dialog open={confirmOpen} onOpenChange={open => { if (!saving) { setConfirmOpen(open); setPassword("") } }}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" showCloseButton={!saving} onEscapeKeyDown={e => { if (saving) e.preventDefault() }} onInteractOutside={e => { if (saving) e.preventDefault() }}>
        <DialogHeader><DialogTitle>部屋タイプ別の変更を一括承認</DialogTitle><DialogDescription>{changes.length}件すべてをアプリに保存します。外部の販売料金は変更されません。</DialogDescription></DialogHeader>
        <div className="max-h-[35dvh] overflow-auto rounded-md border" role="region" aria-label="承認する変更一覧" tabIndex={0}><table className="w-full text-sm"><thead className="sticky top-0 bg-background"><tr><th scope="col" className="p-2 text-left">宿泊日</th><th scope="col" className="p-2 text-left">部屋タイプ</th><th scope="col" className="p-2 text-left">承認済み → 変更</th></tr></thead><tbody>{changes.map(c => <tr key={rankCellKey(c)} className="border-t"><td className="p-2 whitespace-nowrap">{c.date}</td><td className="p-2 break-words">{typeName(c.roomTypeId)}</td><td className="p-2 whitespace-nowrap">{saved.get(rankCellKey(c))?.label ?? "未設定"} → {label(c.rank)}（{saved.get(rankCellKey(c)) ? c.rank === saved.get(rankCellKey(c))!.rank ? "KEEP" : c.rank > saved.get(rankCellKey(c))!.rank ? "UP" : "DOWN" : "初回設定"}）</td></tr>)}</tbody></table></div>
        <p className="text-sm break-all">承認者：{user?.name}（{user?.email}）</p>
        <form className="space-y-4" onSubmit={e => { e.preventDefault(); void approve() }}>
          <div className="space-y-2"><label htmlFor="rank-approval-password" className="text-sm">ログインパスワード</label><PasswordInput id="rank-approval-password" autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} disabled={saving} aria-invalid={Boolean(saveError)} aria-describedby={saveError ? "rank-approval-error" : undefined} /></div>
          {saveError && <p id="rank-approval-error" role="alert" className="text-sm text-negative">{saveError}</p>}
          <div className="flex flex-wrap justify-end gap-2"><Button type="button" variant="outline" disabled={saving} onClick={() => { setConfirmOpen(false); setPassword("") }}>戻る</Button><Button type="submit" disabled={!password || saving || !changes.length}>{saving ? "承認しています…" : `${changes.length}件を承認して保存`}</Button></div>
        </form>
      </DialogContent>
    </Dialog>
    <Dialog open={resetOpen} onOpenChange={setResetOpen}><DialogContent><DialogHeader><DialogTitle>この月の未承認案を取り消しますか？</DialogTitle><DialogDescription>表示していない部屋タイプを含む{changes.length}件を取り消します。承認済みランクは変わりません。</DialogDescription></DialogHeader><div className="flex justify-end gap-2"><Button variant="outline" onClick={() => setResetOpen(false)}>編集を続ける</Button><Button onClick={() => { setDrafts({}); setSaveError(null); setResetOpen(false) }}>未承認案を取り消す</Button></div></DialogContent></Dialog>
  </section>
}
function RankCells({ saved, detail, recommendation, children, difference, changed, demand }: { saved: string; detail: string; recommendation: string; children: React.ReactNode; difference: React.ReactNode; changed: boolean; demand: string }) {
  return <><td className={`text-center ${changed ? "bg-blue-50/60 dark:bg-blue-950/30" : ""}`} title={detail}>{saved}{difference}</td><td className="text-center">{recommendation}<span className="block text-xs text-muted-foreground">需要 {demand}</span></td><td>{children}</td></>
}
