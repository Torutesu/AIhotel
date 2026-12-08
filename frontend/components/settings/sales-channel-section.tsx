"use client"

// 販売チャネルのマスタ（はいむるぶし導入計画 P1-5、A-06 / GET・POST・PUT・DELETE /settings/sales-channels）
// 予約明細・チャネル別実績のチャネルの値に、表示名・区分（OTA・リアル AGT・直販 など）・手数料率を結びつける。
// 分析のチャネル別で、区分ごとの集計とネット ADR（手数料を引いた ADR）に使う。登録・編集・削除は MANAGER 以上。

import { useState } from "react"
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
import { api, ApiClientError, type SalesChannel, type SalesChannelInput } from "@/lib/api"
import { ROLE_LABELS, canManage } from "@shared/types"

export const CHANNEL_CATEGORY_SUGGESTIONS = ["OTA", "リアルAGT", "直販", "団体", "その他"]

export interface ChannelFormState {
  code: string
  name: string
  category: string
  commissionRate: string
}

const EMPTY_FORM: ChannelFormState = { code: "", name: "", category: "", commissionRate: "" }

/** 入力を確かめて API の形にする（純関数）。手数料率は % で入れる */
export function toChannelInput(form: ChannelFormState): { input?: SalesChannelInput; error?: string } {
  if (!form.code.trim()) return { error: "予約データのチャネルの値を入力してください" }
  if (!form.name.trim()) return { error: "表示名を入力してください" }
  let commissionRate: number | null = null
  if (form.commissionRate.trim() !== "") {
    const n = Number(form.commissionRate)
    if (!Number.isFinite(n) || n < 0 || n > 100) return { error: "手数料率は0〜100%で入力してください" }
    commissionRate = Math.round(n * 10) / 1000
  }
  return { input: { code: form.code.trim(), name: form.name.trim(), category: form.category.trim() || null, commissionRate } }
}

export function SalesChannelSection() {
  const { hotelId, user } = useAuth()
  const editable = canManage(user?.role)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editing, setEditing] = useState<SalesChannel | null>(null)
  const [form, setForm] = useState<ChannelFormState>(EMPTY_FORM)
  const [formError, setFormError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [pendingDelete, setPendingDelete] = useState<SalesChannel | null>(null)

  const { data, loading, error, reload } = useApiQuery(hotelId ? () => api.salesChannels(hotelId) : null, [hotelId], "販売チャネルの取得に失敗しました")
  const channels = data ?? []

  const openDialog = (target: SalesChannel | null) => {
    setEditing(target)
    setFormError(null)
    setForm(
      target
        ? {
            code: target.code,
            name: target.name,
            category: target.category ?? "",
            commissionRate: target.commissionRate == null ? "" : String(Math.round(target.commissionRate * 1000) / 10),
          }
        : EMPTY_FORM,
    )
    setDialogOpen(true)
  }

  const save = async () => {
    if (!hotelId) return
    const { input, error: message } = toChannelInput(form)
    if (!input) {
      setFormError(message ?? "入力を確かめてください")
      return
    }
    setSaving(true)
    try {
      if (editing) {
        await api.updateSalesChannel(editing.id, hotelId, input)
        toast.success("販売チャネルを更新しました")
      } else {
        await api.createSalesChannel(hotelId, input)
        toast.success("販売チャネルを登録しました")
      }
      setDialogOpen(false)
      await reload()
    } catch (err) {
      setFormError(err instanceof ApiClientError ? err.message : "販売チャネルの保存に失敗しました")
    } finally {
      setSaving(false)
    }
  }

  const remove = async (target: SalesChannel) => {
    if (!hotelId) return
    try {
      await api.deleteSalesChannel(target.id, hotelId)
      toast.success("販売チャネルを削除しました")
      await reload()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "販売チャネルの削除に失敗しました")
    }
  }

  const set = (key: keyof ChannelFormState) => (value: string) => setForm((prev) => ({ ...prev, [key]: value }))

  return (
    <Card>
      <CardHeader className="flex flex-row items-start justify-between gap-4 space-y-0">
        <div>
          <CardTitle>販売チャネル（区分・手数料率）</CardTitle>
          <CardDescription>
            予約データのチャネルの値に、区分（OTA・リアルAGT・直販 など）と手数料率を結びつけます。分析のチャネル別で区分ごとの集計とネット ADR
            （税抜売上 ×（1 − 手数料率）÷ 室数）を出します。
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
        ) : channels.length === 0 ? (
          <p className="text-sm text-muted-foreground">登録された販売チャネルはありません。登録しないチャネルは「未分類」・手数料率なしで集計します。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-2 font-medium">チャネルの値</th>
                  <th className="py-2 pr-2 font-medium">表示名</th>
                  <th className="py-2 pr-2 font-medium">区分</th>
                  <th className="py-2 pr-2 text-right font-medium">手数料率</th>
                  <th className="py-2 font-medium" />
                </tr>
              </thead>
              <tbody>
                {channels.map((c) => (
                  <tr key={c.id} className="border-b last:border-0">
                    <td className="py-2 pr-2 font-mono text-xs">{c.code}</td>
                    <td className="py-2 pr-2">{c.name}</td>
                    <td className="py-2 pr-2">{c.category ?? "未分類"}</td>
                    <td className="py-2 pr-2 text-right tabular-nums">
                      {c.commissionRate == null ? "-" : `${Math.round(c.commissionRate * 1000) / 10}%`}
                    </td>
                    <td className="py-2 text-right whitespace-nowrap">
                      {editable && (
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
        {!editable && <p className="mt-2 text-xs text-muted-foreground">登録・編集は{ROLE_LABELS.MANAGER}以上ができます。</p>}
      </CardContent>

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{editing ? "販売チャネルを編集" : "販売チャネルを登録"}</DialogTitle>
            <DialogDescription>チャネルの値は予約データに入っている値（例: 楽天トラベル・RAKUTEN）。大文字小文字は区別しません。</DialogDescription>
          </DialogHeader>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <Label htmlFor="channel-code">チャネルの値</Label>
              <Input id="channel-code" value={form.code} onChange={(e) => set("code")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="channel-name">表示名</Label>
              <Input id="channel-name" value={form.name} onChange={(e) => set("name")(e.target.value)} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="channel-category">区分</Label>
              <Input id="channel-category" list="channel-category-options" value={form.category} onChange={(e) => set("category")(e.target.value)} />
              <datalist id="channel-category-options">
                {CHANNEL_CATEGORY_SUGGESTIONS.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </div>
            <div className="space-y-1">
              <Label htmlFor="channel-commission">手数料率（%）</Label>
              <Input id="channel-commission" inputMode="decimal" value={form.commissionRate} onChange={(e) => set("commissionRate")(e.target.value)} />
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
        title="販売チャネルを削除しますか？"
        description={pendingDelete ? `${pendingDelete.name}（${pendingDelete.code}）` : ""}
        confirmLabel="削除"
        onConfirm={() => {
          if (pendingDelete) void remove(pendingDelete)
          setPendingDelete(null)
        }}
      />
    </Card>
  )
}
