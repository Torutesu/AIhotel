"use client"

import { useMemo, useState } from "react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from "@/components/ui/dialog"
import { PasswordInput } from "@/components/ui/password-input"
import { ErrorState } from "@/components/error-state"
import { Skeleton } from "@/components/ui/skeleton"
import { useApiQuery } from "@/hooks/use-api-query"
import { useAuth } from "@/components/auth-provider"
import { api, ApiClientError, type PricingCalendarDay } from "@/lib/api"
import { canManage, type RankChange, type RankApprovalState } from "@shared/types"
import { rankCellKey } from "@shared/pricing"
import { toDateStr, startOfToday, parseDateStr, DAY_NAMES } from "@/lib/date"
import { formatYen } from "@/lib/format"
import { downloadCsv } from "@/lib/csv-export"
import { holidayNameOf } from "./pricing-constants"

export function RankReviewSection({ hotelId, year, month, days }: { hotelId: string; year: number; month: number; days: PricingCalendarDay[] }) {
  const { user } = useAuth()
  const allowed = canManage(user?.role)
  const [drafts, setDrafts] = useState<Record<string, RankChange>>({})
  const [filter, setFilter] = useState("all")
  const [confirmOpen, setConfirmOpen] = useState(false)
  const [password, setPassword] = useState("")
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const query = useApiQuery(async () => {
    const [ranks, roomTypes, approvals] = await Promise.all([api.priceRanks(hotelId), api.roomTypes(hotelId), api.rankApprovals(hotelId, year, month)])
    const types = roomTypes.filter(t => t.isActive)
    const calendars = await Promise.all(types.map(async t => ({...await api.pricingCalendar(hotelId, year, month, t.id),roomTypeId:t.id})))
    return { ranks: ranks.filter(r => r.isActive).sort((a,b) => a.rank-b.rank), types, calendars, approvals }
  }, [hotelId,year,month], "部屋タイプ別の料金情報を取得できませんでした")
  const data = query.data
  const types = data?.types ?? []
  const ranks = data?.ranks ?? []
  const visibleTypes = types.filter(t => filter === "all" || filter === t.id)
  const saved = useMemo(() => new Map((data?.approvals.entries ?? []).map(e => [rankCellKey(e),e])),[data?.approvals])
  const today = toDateStr(startOfToday())
  const futureDays = days.filter(d => d.date >= today)
  const changes = Object.values(drafts).sort((a,b) => rankCellKey(a).localeCompare(rankCellKey(b)))
  const label = (rank: number | undefined) => ranks.find(r => r.rank === rank)?.label ?? "—"
  const typeName = (id: string) => types.find(t => t.id === id)?.name ?? "部屋タイプを再確認してください"
  const setRank = (date: string, roomTypeId: string, value: string) => {
    const key=rankCellKey({date,roomTypeId}), rank=Number(value)
    setDrafts(old => { const next={...old}; if(!value || saved.get(key)?.rank === rank)delete next[key];else next[key]={date,roomTypeId,rank};return next })
    setSaveError(null)
  }
  const exportDraft = () => downloadCsv(`部屋タイプ別ランク変更案_${year}-${month}.csv`,[
    ["日付","部屋タイプ","承認済みランク","変更案","状態"],
    ...changes.map(c => [c.date,typeName(c.roomTypeId),saved.get(rankCellKey(c))?.label ?? "未設定",label(c.rank),"未承認・外部未送信"]),
  ])
  const approve = async () => {
    if(!data || !allowed || !password || saving || !changes.length)return
    setSaving(true);setSaveError(null)
    try {
      const result:RankApprovalState=await api.approveRanks({hotelId,year,month,expectedVersion:data.approvals.version,password,changes})
      query.setData(old => old ? {...old,approvals:result} : old)
      setDrafts({});setPassword("");setConfirmOpen(false)
      toast.success(`${changes.length}件を一括承認しました`,{description:"アプリに保存しました。サイトコントローラーには送信していません。"})
    } catch(error) {
      const message=error instanceof ApiClientError ? error.message : "承認に失敗しました。通信状況を確認してください"
      setSaveError(message)
      if(error instanceof ApiClientError && error.status === 409) {
        setConfirmOpen(false);setPassword("");await query.reload()
      }
    } finally {setSaving(false)}
  }
  return <Card>
    <CardHeader>
      <CardTitle>部屋タイプ別ランク変更</CardTitle>
      <p className="text-sm text-muted-foreground">部屋タイプ・宿泊日ごとにランクを選び、変更内容を確認して一括承認します。ランクは人数共通で、料金は人数別マスタに従います。</p>
      <p className="border-l-2 pl-3 text-sm">承認するとアプリに保存されます。サイトコントローラーは未連携のため、外部の販売料金は変更されません。</p>
      {!allowed && <p className="text-sm text-muted-foreground">閲覧のみです。変更・承認は管理者またはマネージャーが行えます。</p>}
    </CardHeader>
    <CardContent className="space-y-4">
      {query.loading ? <Skeleton className="h-64" /> : query.error ? <ErrorState message={query.error} onRetry={query.reload} /> : !types.length || !ranks.length ? <p className="text-sm">設定画面で有効な部屋タイプと料金ランクを登録してください。</p> : <>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <label className="flex items-center gap-2 text-sm">部屋タイプ
            <select aria-label="変更する部屋タイプ" className="h-11 max-w-full rounded-md border bg-background px-3" value={filter} onChange={e=>setFilter(e.target.value)} disabled={saving}>
              <option value="all">すべての部屋タイプ</option>{types.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}
            </select>
          </label>
          <p className="text-sm" role="status">未承認 {changes.length}件{filter !== "all" && changes.some(c=>c.roomTypeId !== filter) ? "（表示外の部屋タイプを含む）" : ""}</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button disabled={!allowed || !changes.length || saving} onClick={()=>{setPassword("");setSaveError(null);setConfirmOpen(true)}}>一括承認（{changes.length}件）</Button>
          <Button variant="outline" disabled={!changes.length || saving} onClick={exportDraft}>変更案をCSVで控える</Button>
        </div>
        {saveError && !confirmOpen && <p role="alert" className="text-sm text-negative">{saveError}</p>}
        <p className="text-xs text-muted-foreground">表は縦横にスクロールできます。未承認の変更は枠で強調します。部屋タイプで絞っても、一括承認にはすべての変更案が含まれます。</p>
        <div className="data-grid-scroll" role="region" aria-label="部屋タイプ別ランク変更の表" tabIndex={0}>
          <table className="text-sm" style={{minWidth:Math.max(440,visibleTypes.length*310+100)}}>
            <thead><tr><th rowSpan={2} scope="col" className="text-left">宿泊日</th>{visibleTypes.map(t=><th key={t.id} colSpan={3} scope="colgroup">{t.name}</th>)}</tr><tr>{visibleTypes.flatMap(t=>[<th key={`${t.id}-saved`}>承認済み</th>,<th key={`${t.id}-suggested`}>推奨</th>,<th key={`${t.id}-edit`}>変更ランク</th>])}</tr></thead>
            <tbody>{futureDays.map(day=>{
              const date=parseDateStr(day.date)
              return <tr key={day.date}><th scope="row" className="text-left"><span className={holidayNameOf(date)||date.getDay()===0 ? "text-negative" : date.getDay()===6 ? "text-blue-700 dark:text-blue-300" : ""}>{date.getMonth()+1}/{date.getDate()}（{DAY_NAMES[date.getDay()]}）</span></th>{visibleTypes.map(t=>{
                const key=rankCellKey({date:day.date,roomTypeId:t.id}), approved=saved.get(key), change=drafts[key]
                const recommended=data?.calendars.find(c=>c.roomTypeId===t.id)?.calendar.find(d=>d.date===day.date)
                return <RankCells key={key} saved={approved?.label ?? "未設定"} detail={approved ? `${approved.approvedBy}・${new Date(approved.approvedAt).toLocaleString("ja-JP")}` : "アプリでまだ承認されていません"} recommendation={recommended?.rankLabel ?? "—"}>
                  <select aria-label={`${day.date} ${t.name}の変更ランク`} className={`h-11 rounded-md border bg-background px-3 ${change ? "border-foreground ring-1 ring-foreground" : ""}`} disabled={!allowed||saving} value={change?.rank ?? approved?.rank ?? ""} onChange={e=>setRank(day.date,t.id,e.target.value)}>
                    <option value="">{approved ? `変更を取り消す（${approved.label}）` : "変更しない"}</option>{ranks.map(r=><option key={r.id} value={r.rank}>{r.label}</option>)}
                  </select>
                </RankCells>
              })}</tr>
            })}</tbody>
          </table>
          {!futureDays.length && <p className="p-6 text-sm">この月には変更できる日がありません。当月以降を選択してください。</p>}
        </div>
        <details className="rounded-lg border p-4"><summary className="cursor-pointer text-sm font-medium">料金マスタ（人数別料金）</summary><div className="data-grid-scroll mt-3" role="region" aria-label="人数別料金マスタ" tabIndex={0}><table className="text-sm"><thead><tr><th>ランク</th><th>1名</th><th>2名</th><th>3名</th><th>4名</th></tr></thead><tbody>{ranks.map(r=><tr key={r.id}><th scope="row">{r.label}</th>{[r.price1P,r.price2P,r.price3P,r.price4P].map((price,i)=><td key={i} className="text-right">{formatYen(price)}</td>)}</tr>)}</tbody></table></div></details>
      </>}
    </CardContent>
    <Dialog open={confirmOpen} onOpenChange={open=>{if(!saving){setConfirmOpen(open);setPassword("")}}}>
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl" showCloseButton={!saving} onEscapeKeyDown={e=>{if(saving)e.preventDefault()}} onInteractOutside={e=>{if(saving)e.preventDefault()}}>
        <DialogHeader><DialogTitle>部屋タイプ別の変更を一括承認</DialogTitle><DialogDescription>{changes.length}件すべてをアプリに保存します。外部の販売料金は変更されません。</DialogDescription></DialogHeader>
        <div className="max-h-[35dvh] overflow-auto rounded-md border" role="region" aria-label="承認する変更一覧" tabIndex={0}><table className="w-full text-sm"><thead><tr><th className="p-2">宿泊日</th><th>部屋タイプ</th><th>承認済み → 変更</th></tr></thead><tbody>{changes.map(c=><tr key={rankCellKey(c)} className="border-t"><td className="p-2 whitespace-nowrap">{c.date}</td><td className="p-2">{typeName(c.roomTypeId)}</td><td className="p-2 whitespace-nowrap">{saved.get(rankCellKey(c))?.label ?? "未設定"} → {label(c.rank)}</td></tr>)}</tbody></table></div>
        <p className="text-sm break-all">承認者：{user?.name}（{user?.email}）</p>
        <label className="space-y-2 text-sm">ログインパスワード<PasswordInput id="rank-approval-password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} disabled={saving} /></label>
        {saveError && <p role="alert" className="text-sm text-negative">{saveError}</p>}
        <div className="flex flex-wrap justify-end gap-2"><Button variant="outline" disabled={saving} onClick={()=>{setConfirmOpen(false);setPassword("")}}>戻る</Button><Button disabled={!password||saving||!changes.length} onClick={()=>void approve()}>{saving ? "承認しています…" : `${changes.length}件を承認して保存`}</Button></div>
      </DialogContent>
    </Dialog>
  </Card>
}
function RankCells({saved,detail,recommendation,children}:{saved:string;detail:string;recommendation:string;children:React.ReactNode}) {
  return <><td className="text-center" title={detail}>{saved}</td><td className="text-center">{recommendation}</td><td>{children}</td></>
}
