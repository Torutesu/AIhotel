"use client"

// 団体（はいむるぶし導入計画 P1-4 / GET・POST・PUT・DELETE /settings/groups）
// 団体の登録（ブロック室数・種別・代理店・確度・wash 率）と、予約明細の団体コードで照合した実予約を並べる。
// 在庫表の wash 想定は、ここの wash 率（無ければ同じ種別の過去の取消の率）を使う。登録・編集・削除は MANAGER 以上。

import { useMemo, useState } from "react"
import { Edit2, Loader2, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, ApiClientError, type GroupBooking, type GroupBookingInput, type GroupStatus } from "@/lib/api"
import { ROLE_LABELS, canManage } from "@shared/types"

export const GROUP_STATUS_LABELS: Record<GroupStatus, string> = {
  tentative: "仮",
  confirmed: "確定",
  cancelled: "取消",
}

const WASH_SOURCE_LABELS: Record<GroupBooking["washRateSource"], string> = {
  registered: "登録",
  historical: "過去の率",
  none: "なし",
}

const SELECT_CLASS =
  "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"

export interface GroupFormState {
  code: string
  name: string
  groupType: string
  agent: string
  stayStartDate: string
  stayEndDate: string
  rooms: string
  certainty: string
  washRate: string
  notes: string
  status: GroupStatus
}

const EMPTY_FORM: GroupFormState = {
  code: "",
  name: "",
  groupType: "",
  agent: "",
  stayStartDate: "",
  stayEndDate: "",
  rooms: "",
  certainty: "",
  washRate: "",
  notes: "",
  status: "confirmed",
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 入力を確かめて API の形にする（純関数）。確度・wash 率は % で入れる */
export function toGroupInput(form: GroupFormState): { input?: GroupBookingInput; error?: string } {
  if (!form.name.trim()) return { error: "団体名を入力してください" }
  if (!DATE_RE.test(form.stayStartDate) || !DATE_RE.test(form.stayEndDate)) return { error: "到着日とチェックアウト日を入力してください" }
  if (form.stayEndDate <= form.stayStartDate) return { error: "チェックアウト日は到着日より後にしてください" }
  const rooms = Number(form.rooms)
  if (form.rooms.trim() === "" || !Number.isInteger(rooms) || rooms < 0) return { error: "室数は0以上の整数で入力してください" }
  const percent = (value: string, label: string): { value: number | null; error?: string } => {
    if (value.trim() === "") return { value: null }
    const n = Number(value)
    if (!Number.isFinite(n) || n < 0 || n > 100) return { value: null, error: `${label}は0〜100%で入力してください` }
    return { value: n }
  }
  const certainty = percent(form.certainty, "確度")
  if (certainty.error) return { error: certainty.error }
  const wash = percent(form.washRate, "wash 率")
  if (wash.error) return { error: wash.error }
  return {
    input: {
      code: form.code.trim() || null,
      name: form.name.trim(),
      groupType: form.groupType.trim() || null,
      agent: form.agent.trim() || null,
      stayStartDate: form.stayStartDate,
      stayEndDate: form.stayEndDate,
      rooms,
      certainty: certainty.value == null ? null : Math.round(certainty.value),
      washRate: wash.value == null ? null : Math.round(wash.value * 10) / 1000,
      notes: form.notes.trim() || null,
      status: form.status,
    },
  }
}

const pct = (rate: number) => `${Math.round(rate * 1000) / 10}%`

export function GroupBookingSection() {
  const { hotelId, user } = useAuth()
  const editable = canManage(user?.role)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<GroupBooking | null>(null)
  const [form, setForm] = useState<GroupFormState>(EMPTY_FORM)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<GroupBooking | null>(null)

  const { data, loading, error, reload } = useApiQuery(hotelId ? () => api.groupBookings(hotelId) : null, [hotelId], "団体の取得に失敗しました")
  const groups = useMemo(() => data?.groups ?? [], [data])
  const rates = Object.entries(data?.historicalWashRates ?? {})

  const openDialog = (target: GroupBooking | null) => {
    setEditing(target)
    setFormError(null)
    setForm(
      target
        ? {
            code: target.code ?? "",
            name: target.name,
            groupType: target.groupType ?? "",
            agent: target.agent ?? "",
            stayStartDate: target.stayStartDate,
            stayEndDate: target.stayEndDate,
            rooms: String(target.rooms),
            certainty: target.certainty == null ? "" : String(target.certainty),
            washRate: target.washRate == null ? "" : String(Math.round(target.washRate * 1000) / 10),
            notes: target.notes ?? "",
            status: target.status,
          }
        : EMPTY_FORM,
    )
    setDialogOpen(true)
  }

  const save = async () => {
    if (!hotelId) return
    const { input, error: message } = toGroupInput(form)
    if (!input) {
      setFormError(message ?? "入力を確かめてください")
      return
    }
    setSaving(true)
    try {
      if (editing) {
        await api.updateGroupBooking(editing.id, hotelId, input)
        toast.success("団体を更新しました")
      } else {
        await api.createGroupBooking(hotelId, input)
        toast.success("団体を登録しました")
      }
      setDialogOpen(false)
      await reload()
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : "団体の保存に失敗しました")
    } finally {
      setSaving(false)
    }
  }

  const remove = async (target: GroupBooking) => {
    if (!hotelId) return
    try {
      await api.deleteGroupBooking(target.id, hotelId)
      toast.success("団体を削除しました")
      await reload()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "団体の削除に失敗しました")
    }
  }

  const set = (key: keyof GroupFormState) => (value: string) => setForm((prev) => ({ ...prev, [key]: value }))

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle>団体</CardTitle>
          <CardDescription>
            団体コードで予約明細の実予約と照合します。在庫表の wash 想定（取消見込み）は、ここの wash 率、無ければ同じ団体種別の過去1年の取消の率を使います。
            ブロックしない施設は、室数に実予約の室数を入れてください。
          </CardDescription>
        </div>
        {editable && (
          <Button size="sm" onClick={() => openDialog(null)}>
            <Plus className="mr-1 h-4 w-4" />
            登録
          </Button>
        )}
      </CardHeader>
      <CardContent className="space-y-2">
        {rates.length > 0 && (
          <p className="text-xs text-muted-foreground">
            過去の wash 率: {rates.map(([type, rate]) => `${type} ${pct(rate)}`).join(" / ")}
          </p>
        )}
        {loading ? (
          <Skeleton className="h-24 w-full" />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">登録された団体はありません（30日前から先に泊まる団体を表示）。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-2 font-medium">期間</th>
                  <th className="py-2 pr-2 font-medium">団体</th>
                  <th className="py-2 pr-2 font-medium">種別・代理店</th>
                  <th className="py-2 pr-2 text-right font-medium">室数</th>
                  <th className="py-2 pr-2 text-right font-medium">実予約</th>
                  <th className="py-2 pr-2 text-right font-medium">確度</th>
                  <th className="py-2 pr-2 text-right font-medium">wash</th>
                  <th className="py-2 pr-2 text-right font-medium">想定室数</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {groups.map((g) => (
                  <tr key={g.id} className="border-b last:border-0">
                    <td className="py-2 pr-2 whitespace-nowrap">
                      {g.stayStartDate}〜{g.stayEndDate}
                      <span className="ml-1 text-xs text-muted-foreground">{g.nights}泊</span>
                    </td>
                    <td className="py-2 pr-2">
                      {g.name}
                      {g.code && <span className="ml-1 text-xs text-muted-foreground">{g.code}</span>}
                      {g.status !== "confirmed" && <span className="ml-1 rounded bg-muted px-1 text-xs">{GROUP_STATUS_LABELS[g.status]}</span>}
                    </td>
                    <td className="py-2 pr-2 text-muted-foreground">{[g.groupType, g.agent].filter(Boolean).join("・") || "-"}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{g.rooms}室</td>
                    <td className="py-2 pr-2 text-right tabular-nums">
                      {g.code ? `${g.pickup.pickedUpRooms}室` : "-"}
                      {g.pickup.cancelledRoomNights > 0 && (
                        <span className="block text-xs text-muted-foreground">取消 {g.pickup.cancelledRoomNights}室泊</span>
                      )}
                    </td>
                    <td className="py-2 pr-2 text-right tabular-nums">{g.certainty == null ? "-" : `${g.certainty}%`}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">
                      {pct(g.effectiveWashRate)}
                      <span className="block text-xs text-muted-foreground">{WASH_SOURCE_LABELS[g.washRateSource]}</span>
                    </td>
                    <td className="py-2 pr-2 text-right tabular-nums">{g.expectedRooms}室</td>
                    <td className="py-2 text-right whitespace-nowrap">
                      {editable && (
                        <>
                          <Button variant="ghost" size="icon" aria-label="編集" onClick={() => openDialog(g)}>
                            <Edit2 className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" aria-label="削除" onClick={() => setPendingDelete(g)}>
                            <Trash2 className="h-4 w-4" />
                          </Button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {!editable && <p className="text-xs text-muted-foreground">登録・編集は{ROLE_LABELS.MANAGER}以上ができます。</p>}
      </CardContent>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "団体を編集" : "団体を登録"}</DialogTitle>
            <DialogDescription>室数は1泊あたり。確度と wash 率は % で入れます（wash 率を空にすると過去の率を使います）。</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="col-span-2 space-y-1">
              <Label htmlFor="group-name">団体名</Label>
              <Input id="group-name" value={form.name} onChange={(e) => set("name")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-code">団体コード（PMS）</Label>
              <Input id="group-code" value={form.code} onChange={(e) => set("code")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-type">団体種別</Label>
              <Input
                id="group-type"
                list="group-type-options"
                value={form.groupType}
                onChange={(e) => set("groupType")(e.target.value)}
                placeholder="例: 一般団体・AGT団体・修学旅行"
              />
              <datalist id="group-type-options">
                {(data?.groupTypes ?? []).map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-start">到着日</Label>
              <Input id="group-start" type="date" value={form.stayStartDate} onChange={(e) => set("stayStartDate")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-end">チェックアウト日</Label>
              <Input id="group-end" type="date" value={form.stayEndDate} onChange={(e) => set("stayEndDate")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-rooms">室数</Label>
              <Input id="group-rooms" inputMode="numeric" value={form.rooms} onChange={(e) => set("rooms")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-agent">代理店</Label>
              <Input id="group-agent" value={form.agent} onChange={(e) => set("agent")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-certainty">確度（%）</Label>
              <Input id="group-certainty" inputMode="decimal" value={form.certainty} onChange={(e) => set("certainty")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-wash">wash 率（%）</Label>
              <Input id="group-wash" inputMode="decimal" value={form.washRate} onChange={(e) => set("washRate")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-status">状態</Label>
              <select id="group-status" className={SELECT_CLASS} value={form.status} onChange={(e) => set("status")(e.target.value)}>
                {(Object.keys(GROUP_STATUS_LABELS) as GroupStatus[]).map((k) => (
                  <option key={k} value={k}>
                    {GROUP_STATUS_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="group-notes">メモ</Label>
              <Input id="group-notes" value={form.notes} onChange={(e) => set("notes")(e.target.value)} />
            </div>
          </div>
          {formError && <p className="text-sm text-destructive">{formError}</p>}
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDialogOpen(false)} disabled={saving}>
              キャンセル
            </Button>
            <Button onClick={save} disabled={saving}>
              {saving && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              保存
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={pendingDelete != null}
        onOpenChange={(open) => !open && setPendingDelete(null)}
        title="団体を削除しますか？"
        description={pendingDelete ? `${pendingDelete.name}（${pendingDelete.stayStartDate}〜）` : ""}
        confirmLabel="削除"
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete)
          setPendingDelete(null)
        }}
      />
    </Card>
  )
}
