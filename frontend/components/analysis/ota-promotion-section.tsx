"use client"

// OTA販促状況（2026-10 PDF c分析06。フリー分析から独立したタブへ移した）。
// 各 OTA の実績管理画面の販促（キャンペーン・クーポン）の参加状況と実績を一覧にする。
//  - 取得 PC が OTA の画面から取り込む（POST /integrations/imports/ota-promotions）。取り込んだ販促は OTA が正なので画面では直さない。
//    取得していない OTA の販促は、ここから登録もできる（MANAGER 以上）
//  - 掲示順: 販促内容一覧 → OTA販促データ更新（PDF「掲示順を逆に」）
//  - 一覧の項目: 販促名・チャネル・内容・処理期限（終了したら色付け）・実施期間・予約対象期間・参加状況・前年実績、
//    実績は 販売室数・販売額・消費数（クーポンなど）・実費用（増加室数・ADR・REV-Per の影響は出さない。関与数は再調査の後）
//  - 前年実績は OTA の画面の値、なければ前年の同じ名前の販促の参加状況
//  - データは取得 PC が毎週火曜日に取り込み、それ以外の日は OTA ごとの「更新」で取り直しを頼む（取得 PC が次に確認したときに取る）
//  - パスワードそのものはこのシステムに持たない（取得 PC が持つ）。期限だけを持ち、近づいたら知らせる

import { useMemo, useState } from "react"
import { AlertTriangle, Edit2, KeyRound, Loader2, Plus, RefreshCw, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import {
  api,
  ApiClientError,
  type OtaAccount,
  type OtaAccountInput,
  type OtaLastYear,
  type OtaParticipation,
  type OtaPromotion,
  type OtaPromotionInput,
} from "@/lib/api"
import { formatRooms, formatYen } from "@/lib/format"
import { cn } from "@/lib/utils"
import { canManage } from "@shared/types"

export const PASSWORD_ALERT_THRESHOLD_DAYS = 14

export const PARTICIPATION_LABELS: Record<OtaParticipation, string> = { JOINED: "参加", DECLINED: "不参加", UNDECIDED: "検討中" }
const LAST_YEAR_LABELS: Record<OtaLastYear, string> = { JOINED: "参加", DECLINED: "不参加", NONE: "なし" }

const SELECT_CLASS =
  "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"

const pad = (n: number) => String(n).padStart(2, "0")
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const fmtDate = (s: string) => `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))}`
const fmtRange = (a: string | null, b: string | null) => (a && b ? `${fmtDate(a)}〜${fmtDate(b)}` : "-")
/** 取得の時刻（ISO）を JST の M/D に */
export const fmtFetched = (at: string) => new Date(at).toLocaleDateString("ja-JP", { timeZone: "Asia/Tokyo", month: "numeric", day: "numeric" })

/** 確認が要るアカウント（取得の失敗・パスワードの期限が近い・切れた） */
export function accountsNeedingAttention(accounts: OtaAccount[]): OtaAccount[] {
  return accounts.filter(
    (a) => a.status === "FAILED" || (a.passwordDaysLeft != null && a.passwordDaysLeft <= PASSWORD_ALERT_THRESHOLD_DAYS),
  )
}

/** 最後に取り込んだ日（どれかの OTA の取得が成功した最新の時刻） */
export function latestFetch(accounts: OtaAccount[]): string | null {
  return accounts.reduce<string | null>((max, a) => (a.lastFetchedAt && (!max || a.lastFetchedAt > max) ? a.lastFetchedAt : max), null)
}

export interface PromotionFormState {
  name: string
  channel: string
  description: string
  deadline: string
  startDate: string
  endDate: string
  stayStartDate: string
  stayEndDate: string
  participation: OtaParticipation
  soldRooms: string
  sales: string
  redeemed: string
  cost: string
}

const EMPTY_PROMOTION: PromotionFormState = {
  name: "",
  channel: "",
  description: "",
  deadline: "",
  startDate: "",
  endDate: "",
  stayStartDate: "",
  stayEndDate: "",
  participation: "UNDECIDED",
  soldRooms: "",
  sales: "",
  redeemed: "",
  cost: "",
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 入力を確かめて API の形にする（純関数） */
export function toPromotionInput(form: PromotionFormState): { input?: OtaPromotionInput; error?: string } {
  if (!form.name.trim()) return { error: "販促名を入力してください" }
  if (!form.channel.trim()) return { error: "チャネルを入力してください" }
  if (!DATE_RE.test(form.startDate) || !DATE_RE.test(form.endDate)) return { error: "実施期間を入力してください" }
  if (form.endDate < form.startDate) return { error: "実施期間の終わりは初め以降にしてください" }
  if (form.deadline && !DATE_RE.test(form.deadline)) return { error: "処理期限を日付で入力してください" }
  const hasStayStart = form.stayStartDate !== ""
  const hasStayEnd = form.stayEndDate !== ""
  if (hasStayStart !== hasStayEnd) return { error: "予約対象期間は初めと終わりの両方を入力してください" }
  if (hasStayStart && form.stayEndDate < form.stayStartDate) return { error: "予約対象期間の終わりは初め以降にしてください" }
  const counts: Record<"soldRooms" | "sales" | "redeemed" | "cost", number | null> = { soldRooms: null, sales: null, redeemed: null, cost: null }
  const labels = { soldRooms: "販売室数", sales: "販売額", redeemed: "消費数", cost: "実費用" } as const
  for (const key of Object.keys(counts) as Array<keyof typeof counts>) {
    const raw = form[key].replace(/,/g, "").trim()
    if (raw === "") continue
    const n = Number(raw)
    if (!Number.isInteger(n) || n < 0) return { error: `${labels[key]}は0以上の整数で入力してください` }
    counts[key] = n
  }
  return {
    input: {
      name: form.name.trim(),
      channel: form.channel.trim(),
      description: form.description.trim() || null,
      deadline: form.deadline || null,
      startDate: form.startDate,
      endDate: form.endDate,
      stayStartDate: form.stayStartDate || null,
      stayEndDate: form.stayEndDate || null,
      participation: form.participation,
      ...counts,
    },
  }
}

function ParticipationBadge({ label }: { label: string }) {
  return (
    <Badge variant={label === "参加" ? "default" : "outline"} className={cn("text-[11px]", label === "なし" && "text-muted-foreground")}>
      {label}
    </Badge>
  )
}

const errorMessage = (e: unknown, fallback: string) => (e instanceof ApiClientError ? e.message : fallback)

export function OtaPromotionSection() {
  const { hotelId, user } = useAuth()
  const editable = canManage(user?.role)
  const todayIso = useMemo(() => iso(new Date()), [])

  const { data, loading, error, reload } = useApiQuery(
    hotelId
      ? async () => {
          const [promotions, accounts] = await Promise.all([api.otaPromotions(hotelId), api.otaAccounts(hotelId)])
          return { promotions, accounts }
        }
      : null,
    [hotelId],
    "OTA販促の取得に失敗しました",
  )
  const promotions = useMemo(() => data?.promotions ?? [], [data])
  const accounts = useMemo(() => data?.accounts ?? [], [data])
  const attention = accountsNeedingAttention(accounts)
  const lastFetched = latestFetch(accounts)

  // 販促の登録・編集
  const [promotionOpen, setPromotionOpen] = useState(false)
  const [editingPromotion, setEditingPromotion] = useState<OtaPromotion | null>(null)
  const [promotionForm, setPromotionForm] = useState<PromotionFormState>(EMPTY_PROMOTION)
  const [pendingDelete, setPendingDelete] = useState<OtaPromotion | null>(null)
  // OTA アカウントを取得元から外す前の確認（取り直しの依頼・期限の記録も消える）
  const [confirmAccountDelete, setConfirmAccountDelete] = useState(false)
  // OTA アカウントの登録・編集
  const [accountOpen, setAccountOpen] = useState(false)
  const [editingAccount, setEditingAccount] = useState<OtaAccount | null>(null)
  const [accountForm, setAccountForm] = useState<{ channel: string; facilityId: string; passwordExpiresOn: string }>({
    channel: "",
    facilityId: "",
    passwordExpiresOn: "",
  })
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [refreshing, setRefreshing] = useState<string | null>(null)

  const openPromotion = (target: OtaPromotion | null) => {
    setEditingPromotion(target)
    setFormError(null)
    setPromotionForm(
      target
        ? {
            name: target.name,
            channel: target.channel,
            description: target.description ?? "",
            deadline: target.deadline ?? "",
            startDate: target.startDate,
            endDate: target.endDate,
            stayStartDate: target.stayStartDate ?? "",
            stayEndDate: target.stayEndDate ?? "",
            participation: target.participation,
            soldRooms: target.soldRooms == null ? "" : String(target.soldRooms),
            sales: target.sales == null ? "" : String(target.sales),
            redeemed: target.redeemed == null ? "" : String(target.redeemed),
            cost: target.cost == null ? "" : String(target.cost),
          }
        : EMPTY_PROMOTION,
    )
    setPromotionOpen(true)
  }

  const savePromotion = async () => {
    if (!hotelId) return
    const { input, error: invalid } = toPromotionInput(promotionForm)
    if (!input) {
      setFormError(invalid ?? "入力を確認してください")
      return
    }
    setSaving(true)
    try {
      if (editingPromotion) await api.updateOtaPromotion(editingPromotion.id, hotelId, input)
      else await api.createOtaPromotion(hotelId, input)
      toast.success(editingPromotion ? "販促を更新しました" : "販促を登録しました")
      setPromotionOpen(false)
      reload()
    } catch (e) {
      setFormError(errorMessage(e, "販促の保存に失敗しました"))
    } finally {
      setSaving(false)
    }
  }

  const deletePromotion = async () => {
    if (!hotelId || !pendingDelete) return
    try {
      await api.deleteOtaPromotion(pendingDelete.id, hotelId)
      toast.success("販促を削除しました")
      reload()
    } catch (e) {
      toast.error(errorMessage(e, "販促の削除に失敗しました"))
    } finally {
      setPendingDelete(null)
    }
  }

  const openAccount = (target: OtaAccount | null) => {
    setEditingAccount(target)
    setFormError(null)
    setAccountForm({
      channel: target?.channel ?? "",
      facilityId: target?.facilityId ?? "",
      passwordExpiresOn: target?.passwordExpiresOn ?? "",
    })
    setAccountOpen(true)
  }

  const saveAccount = async () => {
    if (!hotelId) return
    if (!accountForm.channel.trim()) {
      setFormError("チャネルを入力してください")
      return
    }
    if (accountForm.passwordExpiresOn && !DATE_RE.test(accountForm.passwordExpiresOn)) {
      setFormError("パスワードの期限を日付で入力してください")
      return
    }
    const input: OtaAccountInput = {
      channel: accountForm.channel.trim(),
      facilityId: accountForm.facilityId.trim() || null,
      passwordExpiresOn: accountForm.passwordExpiresOn || null,
    }
    setSaving(true)
    try {
      await api.saveOtaAccount(hotelId, input)
      toast.success("OTA アカウントを保存しました")
      setAccountOpen(false)
      reload()
    } catch (e) {
      setFormError(errorMessage(e, "OTA アカウントの保存に失敗しました"))
    } finally {
      setSaving(false)
    }
  }

  const deleteAccount = async () => {
    setConfirmAccountDelete(false)
    if (!hotelId || !editingAccount) return
    setSaving(true)
    try {
      await api.deleteOtaAccount(editingAccount.id, hotelId)
      toast.success(`${editingAccount.channel}を取得元から外しました`)
      setAccountOpen(false)
      reload()
    } catch (e) {
      setFormError(errorMessage(e, "OTA アカウントの削除に失敗しました"))
    } finally {
      setSaving(false)
    }
  }

  const requestRefresh = async (account: OtaAccount) => {
    if (!hotelId) return
    setRefreshing(account.id)
    try {
      await api.requestOtaRefresh(account.id, hotelId)
      toast.success(`${account.channel}の取り直しを依頼しました`, { description: "取得 PC が次に確認したときに取得します。" })
      reload()
    } catch (e) {
      toast.error(errorMessage(e, "取り直しの依頼に失敗しました"))
    } finally {
      setRefreshing(null)
    }
  }

  if (loading && !data) {
    return (
      <div className="space-y-4" data-testid="ota-promotion-loading">
        <Skeleton className="h-48 w-full" />
        <Skeleton className="h-28 w-full" />
      </div>
    )
  }
  if (error && !data) return <ErrorState message={error} onRetry={reload} />

  const setPromotionField = <K extends keyof PromotionFormState>(key: K, value: PromotionFormState[K]) =>
    setPromotionForm((f) => ({ ...f, [key]: value }))

  return (
    <div className="space-y-4">
      {attention.length > 0 && (
        <Alert className="border-warning/30 bg-warning/10">
          <AlertTriangle className="h-4 w-4 text-warning" />
          <AlertTitle className="text-sm font-semibold text-warning">OTAアカウントの確認が必要です</AlertTitle>
          <AlertDescription className="mt-1 space-y-1.5 text-xs text-warning/90">
            {attention.map((s) => (
              <div key={s.id} className="flex flex-wrap items-center justify-between gap-2" data-testid="ota-source-alert">
                <p>
                  • <span className="font-semibold">{s.channel}</span>
                  {s.facilityId && `（施設ID: ${s.facilityId}）`}:{" "}
                  {s.status === "FAILED" ? (
                    <span className="font-semibold text-negative">{s.message ?? `${s.channel}のデータが取得できませんでした`}</span>
                  ) : (s.passwordDaysLeft ?? 0) < 0 ? (
                    <span className="font-semibold text-negative">パスワードの期限が切れています</span>
                  ) : (
                    <>
                      パスワードをあと<span className={cn("font-bold", (s.passwordDaysLeft ?? 0) <= 7 && "text-negative")}>{s.passwordDaysLeft}日以内</span>
                      に更新してください
                    </>
                  )}
                </p>
                {editable && (
                  <Button variant="outline" size="sm" className="h-7 gap-1.5 text-xs" onClick={() => openAccount(s)}>
                    <KeyRound className="h-3.5 w-3.5" />
                    パスワード更新
                  </Button>
                )}
              </div>
            ))}
            <p className="text-[10px]">
              ※ パスワードは OTA の管理画面と取得 PC で変えてから、新しい期限をここに入れてください（このシステムはパスワードを持ちません）。
              OTAによっては3か月単位でのパスワード更新が求められます
            </p>
          </AlertDescription>
        </Alert>
      )}

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0 pb-3">
          <div className="space-y-1">
            <CardTitle className="text-base font-medium">販促内容一覧</CardTitle>
            <p className="text-xs text-muted-foreground">
              各 OTA の実績管理画面の値です。処理期限を過ぎた販促は色を付けています。関与数（販促が予約に関わった数）は再調査の後に表示します。
            </p>
          </div>
          {editable && (
            <Button size="sm" variant="outline" className="h-8 shrink-0 gap-1.5 text-xs" onClick={() => openPromotion(null)}>
              <Plus className="h-3.5 w-3.5" />
              販促を登録
            </Button>
          )}
        </CardHeader>
        <CardContent className="pt-0">
          {promotions.length === 0 ? (
            <p className="rounded-md border border-dashed p-6 text-center text-xs text-muted-foreground" data-testid="ota-promotion-empty">
              販促はまだありません。取得 PC が OTA の実績管理画面から取り込むと、ここに並びます。取得していない OTA の販促は「販促を登録」から入れられます。
            </p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1200px] whitespace-nowrap text-xs" data-testid="ota-promotion-table">
                <thead>
                  <tr className="border-b">
                    <th colSpan={8} className="px-2 py-1.5" />
                    <th colSpan={4} className="border-l px-2 py-1.5 text-center font-medium">実績</th>
                    {editable && <th className="px-2 py-1.5" />}
                  </tr>
                  <tr className="border-b">
                    <th className="px-2 py-2 text-left font-medium">販促名</th>
                    <th className="px-2 py-2 text-left font-medium">チャネル</th>
                    <th className="px-2 py-2 text-left font-medium">内容</th>
                    <th className="px-2 py-2 text-left font-medium">処理期限</th>
                    <th className="px-2 py-2 text-left font-medium">実施期間</th>
                    <th className="px-2 py-2 text-left font-medium">予約対象期間</th>
                    <th className="px-2 py-2 text-center font-medium">参加状況</th>
                    <th className="px-2 py-2 text-center font-medium">前年実績</th>
                    <th className="border-l px-2 py-2 text-right font-medium">販売室数</th>
                    <th className="px-2 py-2 text-right font-medium">販売額</th>
                    <th className="px-2 py-2 text-right font-medium">消費数</th>
                    <th className="px-2 py-2 text-right font-medium">実費用</th>
                    {editable && <th className="px-2 py-2" />}
                  </tr>
                </thead>
                <tbody>
                  {promotions.map((p) => {
                    const closed = p.deadline != null && p.deadline < todayIso
                    return (
                      <tr key={p.id} className="border-b hover:bg-muted/50">
                        <td className="px-2 py-2 font-medium">
                          {p.name}
                          {!p.fromOta && <span className="ml-1 text-[10px] text-muted-foreground">（手入力）</span>}
                        </td>
                        <td className="px-2 py-2">{p.channel}</td>
                        <td className="whitespace-normal px-2 py-2 text-muted-foreground">{p.description ?? "-"}</td>
                        <td className={cn("px-2 py-2", closed && "bg-muted font-medium text-muted-foreground")} data-closed={closed || undefined}>
                          {p.deadline ? fmtDate(p.deadline) : "-"}
                          {closed && <span className="ml-1 text-[10px]">終了</span>}
                        </td>
                        <td className="px-2 py-2">{fmtRange(p.startDate, p.endDate)}</td>
                        <td className="px-2 py-2">{fmtRange(p.stayStartDate, p.stayEndDate)}</td>
                        <td className="px-2 py-2 text-center">
                          <ParticipationBadge label={PARTICIPATION_LABELS[p.participation]} />
                        </td>
                        <td className="px-2 py-2 text-center" title={p.lastYearSource === "matched" ? "前年の同じ名前の販促から" : undefined}>
                          <ParticipationBadge label={LAST_YEAR_LABELS[p.lastYearParticipation]} />
                        </td>
                        <td className="border-l px-2 py-2 text-right tabular-nums">{formatRooms(p.soldRooms)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{formatYen(p.sales)}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{p.redeemed == null ? "-" : `${p.redeemed.toLocaleString()}枚`}</td>
                        <td className="px-2 py-2 text-right tabular-nums">{formatYen(p.cost)}</td>
                        {editable && (
                          <td className="px-2 py-2 text-right">
                            {!p.fromOta && (
                              <div className="flex justify-end gap-1">
                                <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`${p.name}を編集`} onClick={() => openPromotion(p)}>
                                  <Edit2 className="h-3.5 w-3.5" />
                                </Button>
                                <Button variant="ghost" size="icon" className="h-7 w-7" aria-label={`${p.name}を削除`} onClick={() => setPendingDelete(p)}>
                                  <Trash2 className="h-3.5 w-3.5" />
                                </Button>
                              </div>
                            )}
                          </td>
                        )}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-2 text-[10px] text-muted-foreground">
            消費数はクーポンなど枚数のある販促だけです。実績は実施期間が始まってから入ります。前年実績は OTA の画面の値、なければ前年の同じ名前の販促の参加状況です。
          </p>
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="flex flex-row items-start justify-between gap-2 space-y-0 pb-3">
          <div className="space-y-1">
            <CardTitle className="text-base font-medium">OTA販促データ更新</CardTitle>
            <p className="text-xs text-muted-foreground">
              取得 PC が毎週火曜日にデータを更新します（前回 {lastFetched ? fmtFetched(lastFetched) : "まだ取得していません"}）。
              それ以外の日に更新したいときは、対象 OTA の更新ボタンを押してください（取得 PC が次に確認したときに取り直します）。
            </p>
          </div>
          {editable && (
            <Button size="sm" variant="outline" className="h-8 shrink-0 gap-1.5 text-xs" onClick={() => openAccount(null)}>
              <Plus className="h-3.5 w-3.5" />
              OTA を登録
            </Button>
          )}
        </CardHeader>
        <CardContent className="pt-0">
          {accounts.length === 0 ? (
            <p className="rounded-md border border-dashed p-6 text-center text-xs text-muted-foreground" data-testid="ota-account-empty">
              取得元の OTA がまだありません。取得 PC が取り込むと OTA ごとの取得状況がここに並びます。施設ID やパスワードの期限は「OTA を登録」から先に入れられます。
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
              {accounts.map((s) => {
                const failed = s.status === "FAILED"
                return (
                  <div key={s.id} className={cn("flex flex-col gap-2 rounded-lg border p-3", failed && "border-negative/40 bg-negative/5")}>
                    <div className="flex items-start justify-between gap-1">
                      <p className="text-sm font-medium">{s.channel}</p>
                      {editable && (
                        <button
                          type="button"
                          className="text-muted-foreground hover:text-foreground"
                          aria-label={`${s.channel}の設定`}
                          onClick={() => openAccount(s)}
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                    <p className={cn("text-[10px]", failed ? "text-negative" : "text-muted-foreground")}>
                      {failed ? "取得に失敗しました" : s.lastFetchedAt ? `${fmtFetched(s.lastFetchedAt)} 更新` : "未取得"}
                    </p>
                    {s.refreshRequestedAt && <p className="text-[10px] text-primary">取り直しを依頼中</p>}
                    {editable && (
                      <Button
                        variant="outline"
                        size="sm"
                        className="h-7 gap-1.5 text-xs"
                        aria-label={`${s.channel}の販促データを更新`}
                        disabled={refreshing === s.id || s.refreshRequestedAt != null}
                        onClick={() => requestRefresh(s)}
                      >
                        {refreshing === s.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
                        更新
                      </Button>
                    )}
                  </div>
                )
              })}
            </div>
          )}
        </CardContent>
      </Card>

      <Dialog open={promotionOpen} onOpenChange={setPromotionOpen}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{editingPromotion ? "販促を編集" : "販促を登録"}</DialogTitle>
            <DialogDescription>取得 PC で取り込んでいない OTA の販促を入れます。OTA から取り込んだ販促は OTA の画面が正です。</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 space-y-1">
              <Label htmlFor="ota-name">販促名</Label>
              <Input id="ota-name" value={promotionForm.name} onChange={(e) => setPromotionField("name", e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ota-channel">チャネル</Label>
              <Input id="ota-channel" list="ota-channel-list" value={promotionForm.channel} onChange={(e) => setPromotionField("channel", e.target.value)} />
              <datalist id="ota-channel-list">
                {accounts.map((a) => (
                  <option key={a.id} value={a.channel} />
                ))}
              </datalist>
            </div>
            <div className="space-y-1">
              <Label htmlFor="ota-participation">参加状況</Label>
              <select
                id="ota-participation"
                className={SELECT_CLASS}
                value={promotionForm.participation}
                onChange={(e) => setPromotionField("participation", e.target.value as OtaParticipation)}
              >
                {(Object.keys(PARTICIPATION_LABELS) as OtaParticipation[]).map((k) => (
                  <option key={k} value={k}>
                    {PARTICIPATION_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-2 space-y-1">
              <Label htmlFor="ota-description">内容</Label>
              <Input id="ota-description" value={promotionForm.description} onChange={(e) => setPromotionField("description", e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ota-deadline">処理期限</Label>
              <Input id="ota-deadline" type="date" value={promotionForm.deadline} onChange={(e) => setPromotionField("deadline", e.target.value)} />
            </div>
            <div />
            <div className="space-y-1">
              <Label htmlFor="ota-start">実施期間（初め）</Label>
              <Input id="ota-start" type="date" value={promotionForm.startDate} onChange={(e) => setPromotionField("startDate", e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ota-end">実施期間（終わり）</Label>
              <Input id="ota-end" type="date" value={promotionForm.endDate} onChange={(e) => setPromotionField("endDate", e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ota-stay-start">予約対象期間（初め）</Label>
              <Input id="ota-stay-start" type="date" value={promotionForm.stayStartDate} onChange={(e) => setPromotionField("stayStartDate", e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ota-stay-end">予約対象期間（終わり）</Label>
              <Input id="ota-stay-end" type="date" value={promotionForm.stayEndDate} onChange={(e) => setPromotionField("stayEndDate", e.target.value)} />
            </div>
            {(
              [
                ["soldRooms", "販売室数"],
                ["sales", "販売額（円）"],
                ["redeemed", "消費数（枚）"],
                ["cost", "実費用（円）"],
              ] as const
            ).map(([key, label]) => (
              <div key={key} className="space-y-1">
                <Label htmlFor={`ota-${key}`}>{label}</Label>
                <Input id={`ota-${key}`} inputMode="numeric" value={promotionForm[key]} onChange={(e) => setPromotionField(key, e.target.value)} />
              </div>
            ))}
          </div>
          {formError && <p className="text-sm text-negative">{formError}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setPromotionOpen(false)} disabled={saving}>
              キャンセル
            </Button>
            <Button onClick={savePromotion} disabled={saving}>
              {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
              保存
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={accountOpen} onOpenChange={setAccountOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>{editingAccount ? `${editingAccount.channel}の設定` : "OTA を登録"}</DialogTitle>
            <DialogDescription>
              施設ID とパスワードの期限を入れます。パスワードそのものは取得 PC に設定し、このシステムには入れません。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3">
            <div className="space-y-1">
              <Label htmlFor="ota-account-channel">チャネル</Label>
              <Input
                id="ota-account-channel"
                value={accountForm.channel}
                disabled={editingAccount != null}
                onChange={(e) => setAccountForm((f) => ({ ...f, channel: e.target.value }))}
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ota-account-facility">施設ID</Label>
              <Input id="ota-account-facility" value={accountForm.facilityId} onChange={(e) => setAccountForm((f) => ({ ...f, facilityId: e.target.value }))} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ota-account-expires">パスワードの期限</Label>
              <Input
                id="ota-account-expires"
                type="date"
                value={accountForm.passwordExpiresOn}
                onChange={(e) => setAccountForm((f) => ({ ...f, passwordExpiresOn: e.target.value }))}
              />
            </div>
          </div>
          {formError && <p className="text-sm text-negative">{formError}</p>}
          <div className="flex justify-between gap-2">
            {editingAccount ? (
              <Button variant="ghost" className="text-negative" onClick={() => setConfirmAccountDelete(true)} disabled={saving}>
                取得元から外す
              </Button>
            ) : (
              <span />
            )}
            <div className="flex gap-2">
              <Button variant="outline" onClick={() => setAccountOpen(false)} disabled={saving}>
                キャンセル
              </Button>
              <Button onClick={saveAccount} disabled={saving}>
                {saving && <Loader2 className="mr-1.5 h-4 w-4 animate-spin" />}
                保存
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={pendingDelete != null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title="販促を削除しますか？"
        description={pendingDelete ? `「${pendingDelete.name}」を削除します。` : ""}
        confirmLabel="削除"
        onConfirm={deletePromotion}
      />
      <ConfirmDialog
        open={confirmAccountDelete}
        onOpenChange={setConfirmAccountDelete}
        title="取得元から外しますか？"
        description={editingAccount ? `${editingAccount.channel}を取得元の一覧（パスワードの期限・取得の状況）から外します。取り込み済みの販促は残ります。` : ""}
        confirmLabel="外す"
        onConfirm={() => void deleteAccount()}
      />
    </div>
  )
}
