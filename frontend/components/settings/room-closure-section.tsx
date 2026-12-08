"use client"

// 販売停止（故障・改装・休館 — はいむるぶし導入計画 P1-3 / GET・POST・PUT・DELETE /settings/room-closures）
// 稼働率・RevPAR の分母（販売可能室数 = 客室数 − 止めている室数）と在庫表の故障部屋に使う。
// 登録・編集・削除は MANAGER 以上。取得 PC が PMS から取り込んだものは PMS が正なので、ここでは直せない。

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
import { api, ApiClientError, type RoomClosure, type RoomClosureInput, type RoomClosureKind, type RoomType } from "@/lib/api"
import { ROLE_LABELS, canManage } from "@shared/types"

export const ROOM_CLOSURE_KIND_LABELS: Record<RoomClosureKind, string> = {
  OUT_OF_ORDER: "故障",
  RENOVATION: "改装",
  CLOSED: "休館",
}

const SELECT_CLASS =
  "flex h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"

interface FormState {
  roomTypeId: string
  kind: RoomClosureKind
  startDate: string
  endDate: string
  rooms: string
  reason: string
}

const EMPTY_FORM: FormState = { roomTypeId: "", kind: "OUT_OF_ORDER", startDate: "", endDate: "", rooms: "1", reason: "" }

/** 入力を確かめて API の形にする。問題があればメッセージを返す（純関数） */
export function toClosureInput(form: FormState): { input?: RoomClosureInput; error?: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(form.startDate) || !/^\d{4}-\d{2}-\d{2}$/.test(form.endDate)) {
    return { error: "開始日と終了日を入力してください" }
  }
  if (form.endDate < form.startDate) return { error: "終了日は開始日以降にしてください" }
  const rooms = Number(form.rooms)
  if (!Number.isInteger(rooms) || rooms < 1) return { error: "室数は1以上の整数で入力してください" }
  if (form.reason.trim().length > 200) return { error: "理由は200文字以内で入力してください" }
  return {
    input: {
      roomTypeId: form.roomTypeId || null,
      kind: form.kind,
      startDate: form.startDate,
      endDate: form.endDate,
      rooms,
      reason: form.reason.trim() || null,
    },
  }
}

export function RoomClosureSection() {
  const { hotelId, user } = useAuth()
  const editable = canManage(user?.role)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<RoomClosure | null>(null)
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<RoomClosure | null>(null)

  const { data, loading, error, reload } = useApiQuery<{ closures: RoomClosure[]; roomTypes: RoomType[] }>(
    hotelId
      ? async () => {
          const [closures, roomTypes] = await Promise.all([api.roomClosures(hotelId), api.roomTypes(hotelId)])
          return { closures, roomTypes }
        }
      : null,
    [hotelId],
    "販売停止の取得に失敗しました",
  )
  const closures = useMemo(() => data?.closures ?? [], [data])
  const roomTypes = useMemo(() => (data?.roomTypes ?? []).filter((t) => t.isActive !== false), [data])

  const openDialog = (target: RoomClosure | null) => {
    setEditing(target)
    setFormError(null)
    setForm(
      target
        ? {
            roomTypeId: target.roomTypeId ?? "",
            kind: target.kind,
            startDate: target.startDate,
            endDate: target.endDate,
            rooms: String(target.rooms),
            reason: target.reason ?? "",
          }
        : EMPTY_FORM,
    )
    setDialogOpen(true)
  }

  const save = async () => {
    if (!hotelId) return
    const { input, error: message } = toClosureInput(form)
    if (!input) {
      setFormError(message ?? "入力を確かめてください")
      return
    }
    setSaving(true)
    try {
      if (editing) {
        await api.updateRoomClosure(editing.id, hotelId, input)
        toast.success("販売停止を更新しました")
      } else {
        await api.createRoomClosure(hotelId, input)
        toast.success("販売停止を登録しました")
      }
      setDialogOpen(false)
      await reload()
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : "販売停止の保存に失敗しました")
    } finally {
      setSaving(false)
    }
  }

  const remove = async (target: RoomClosure) => {
    if (!hotelId) return
    try {
      await api.deleteRoomClosure(target.id, hotelId)
      toast.success("販売停止を削除しました")
      await reload()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "販売停止の削除に失敗しました")
    }
  }

  const set = (key: keyof FormState) => (value: string) => setForm((prev) => ({ ...prev, [key]: value }))

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle>販売停止（故障・改装・休館）</CardTitle>
          <CardDescription>
            止めている部屋を除いた販売可能室数で、稼働率・RevPAR を計算します。結果の出た日は、日次実績を取り込んだときの販売可能室数のままです。
            PMS から取り込んだもの（「PMS」）は PMS で直してください。
          </CardDescription>
        </div>
        {editable && (
          <Button size="sm" onClick={() => openDialog(null)}>
            <Plus className="mr-1 h-4 w-4" />
            登録
          </Button>
        )}
      </CardHeader>
      <CardContent>
        {loading ? (
          <Skeleton className="h-24 w-full" />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : closures.length === 0 ? (
          <p className="text-sm text-muted-foreground">止めている部屋はありません（30日前から先を表示）。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-2 font-medium">期間</th>
                  <th className="py-2 pr-2 font-medium">種類</th>
                  <th className="py-2 pr-2 font-medium">部屋タイプ</th>
                  <th className="py-2 pr-2 text-right font-medium">室数</th>
                  <th className="py-2 pr-2 font-medium">理由</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {closures.map((c) => (
                  <tr key={c.id} className="border-b last:border-0">
                    <td className="py-2 pr-2 whitespace-nowrap">
                      {c.startDate === c.endDate ? c.startDate : `${c.startDate}〜${c.endDate}`}
                    </td>
                    <td className="py-2 pr-2">
                      {ROOM_CLOSURE_KIND_LABELS[c.kind]}
                      {c.fromPms && <span className="ml-1 rounded bg-muted px-1 text-xs">PMS</span>}
                    </td>
                    <td className="py-2 pr-2">{c.roomTypeName ?? "全体"}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">{c.rooms}室</td>
                    <td className="py-2 pr-2 text-muted-foreground">{c.reason ?? "-"}</td>
                    <td className="py-2 text-right whitespace-nowrap">
                      {editable && !c.fromPms && (
                        <>
                          <Button variant="ghost" size="icon" aria-label="編集" onClick={() => openDialog(c)}>
                            <Edit2 className="h-4 w-4" />
                          </Button>
                          <Button variant="ghost" size="icon" aria-label="削除" onClick={() => setPendingDelete(c)}>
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
        {!editable && (
          <p className="mt-2 text-xs text-muted-foreground">登録・編集は{ROLE_LABELS.MANAGER}以上ができます。</p>
        )}
      </CardContent>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "販売停止を編集" : "販売停止を登録"}</DialogTitle>
            <DialogDescription>止める泊の初日と最終日（両端を含む）と室数を入れます。</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="closure-start">開始日</Label>
              <Input id="closure-start" type="date" value={form.startDate} onChange={(e) => set("startDate")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="closure-end">終了日</Label>
              <Input id="closure-end" type="date" value={form.endDate} onChange={(e) => set("endDate")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="closure-kind">種類</Label>
              <select id="closure-kind" className={SELECT_CLASS} value={form.kind} onChange={(e) => set("kind")(e.target.value)}>
                {(Object.keys(ROOM_CLOSURE_KIND_LABELS) as RoomClosureKind[]).map((k) => (
                  <option key={k} value={k}>
                    {ROOM_CLOSURE_KIND_LABELS[k]}
                  </option>
                ))}
              </select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="closure-rooms">室数</Label>
              <Input id="closure-rooms" inputMode="numeric" value={form.rooms} onChange={(e) => set("rooms")(e.target.value)} />
            </div>
            <div className="col-span-2 space-y-1">
              <Label htmlFor="closure-room-type">部屋タイプ</Label>
              <select id="closure-room-type" className={SELECT_CLASS} value={form.roomTypeId} onChange={(e) => set("roomTypeId")(e.target.value)}>
                <option value="">全体（タイプを決めない）</option>
                {roomTypes.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}（{t.count}室）
                  </option>
                ))}
              </select>
            </div>
            <div className="col-span-2 space-y-1">
              <Label htmlFor="closure-reason">理由（任意）</Label>
              <Input id="closure-reason" value={form.reason} onChange={(e) => set("reason")(e.target.value)} placeholder="例: 空調の故障" />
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
        title="販売停止を削除しますか？"
        description={pendingDelete ? `${pendingDelete.startDate}〜${pendingDelete.endDate} の ${pendingDelete.rooms}室` : ""}
        confirmLabel="削除"
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete)
          setPendingDelete(null)
        }}
      />
    </Card>
  )
}
