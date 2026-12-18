"use client"

// 競合ホテル設定（X-2 / N-2 / F-SET-03）
// 一覧（GET）・追加（POST）・編集（PUT）・削除（DELETE・論理削除）。
// 登録できるのは最大5件で、上限に達したら追加ボタンを無効化して理由を表示する。

import { useState, useMemo } from "react"
import { Edit2, ExternalLink, Loader2, Plus, Trash2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import {
  CompetitorDialog,
  OTA_FIELDS,
  toOtaUrls,
  type CompetitorFormValues,
} from "@/components/settings/competitor-dialog"
import { api, ApiClientError, type CompetitorSetting } from "@/lib/api"
import { safeExternalUrl } from "@/lib/url"
import { MAX_COMPETITORS_PER_HOTEL, canManage as canManageRole, ROLE_LABELS } from "@shared/types"

const LIMIT_REASON = `競合ホテルは最大${MAX_COMPETITORS_PER_HOTEL}件までです。別の競合の収集を停止してから追加してください`

export function CompetitorSection() {
  const { hotelId, user } = useAuth()
  const canManage = canManageRole(user?.role)

  const [toggle, setToggle] = useState<CompetitorSetting | null>(null)
  const [saving, setSaving] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  /** 編集対象。null なら新規追加 */
  const [editing, setEditing] = useState<CompetitorSetting | null>(null)
  const [pendingDelete, setPendingDelete] = useState<CompetitorSetting | null>(null)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  // ホテル・期間を切り替えた直後に前の条件のレスポンスが遅れて返っても使わない（#91）
  const {
    data: competitorsData,
    loading,
    error,
    reload: load,
  } = useApiQuery<CompetitorSetting[]>(
    hotelId ? () => api.competitorSettings(hotelId) : null,
    [hotelId],
    "競合ホテルの取得に失敗しました",
  )
  const competitors = useMemo(() => (competitorsData ?? []).filter(c => c.isActive !== false), [competitorsData])
  const paused = (competitorsData ?? []).filter(c => c.isActive === false)

  const atLimit = competitors.length >= MAX_COMPETITORS_PER_HOTEL

  const openCreate = () => {
    setEditing(null)
    setDialogOpen(true)
  }

  const openEdit = (competitor: CompetitorSetting) => {
    setEditing(competitor)
    setDialogOpen(true)
  }

  const handleSubmit = async (values: CompetitorFormValues) => {
    if (!hotelId) return
    setSaving(true)
    try {
      const payload = {
        name: values.name.trim(),
        category: values.category.trim() === "" ? null : values.category.trim(),
        address: values.address.trim() === "" ? null : values.address.trim(),
        otaUrls: toOtaUrls(values),
      }
      if (editing) {
        await api.updateCompetitor(editing.id, hotelId, payload)
        toast.success("競合ホテルを更新しました")
      } else {
        await api.createCompetitor({ hotelId, ...payload })
        toast.success("競合ホテルを追加しました")
      }
      setDialogOpen(false)
      setEditing(null)
      await load()
    } catch (err) {
      // 上限超過（400）などバックエンドのメッセージはそのまま見せる
      toast.error(err instanceof ApiClientError ? err.message : "競合ホテルの保存に失敗しました")
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async (competitor: CompetitorSetting) => {
    if (!hotelId) return
    setDeletingId(competitor.id)
    try {
      await api.deleteCompetitor(competitor.id, hotelId)
      toast.success("競合ホテルを削除しました")
      await load()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "競合ホテルの削除に失敗しました")
    } finally {
      setDeletingId(null)
    }
  }

  const changeCollection = async (item: CompetitorSetting) => {
    if (!hotelId || item.hotelId !== hotelId || saving || !canManage) return
    setSaving(true)
    try {
      const result = await api.updateCompetitor(item.id, hotelId, { collectionPaused: item.isActive })
      if (result.isActive === item.isActive) throw new Error()
      toast.success(item.isActive ? "収集を停止しました" : "収集を再開しました")
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "収集状態を変更できませんでした")
    } finally {
      await load()
      setSaving(false)
    }
  }

  const actions = (competitor: CompetitorSetting) => canManage && (
    <div className="flex items-center gap-1">
      <Button size="sm" variant="outline" disabled={saving || (!competitor.isActive && atLimit)}
        title={!competitor.isActive && atLimit ? LIMIT_REASON : undefined}
        aria-label={`${competitor.name} の収集を${competitor.isActive ? "停止" : "再開"}`}
        onClick={() => setToggle(competitor)}>
        {competitor.isActive ? "収集を停止" : "収集を再開"}
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={!canManage}
        onClick={() => openEdit(competitor)}
        aria-label={`競合ホテル ${competitor.name} を編集`}
      >
        <Edit2 className="h-4 w-4" aria-hidden />
      </Button>
      <Button
        variant="ghost"
        size="sm"
        disabled={!canManage || deletingId === competitor.id}
        onClick={() => setPendingDelete(competitor)}
        aria-label={`競合ホテル ${competitor.name} を削除`}
      >
        {deletingId === competitor.id ? (
          <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
        ) : (
          <Trash2 className="h-4 w-4 text-muted-foreground" aria-hidden />
        )}
      </Button>
    </div>
  )

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div>
            <CardTitle>競合ホテル</CardTitle>
            <CardDescription>
              価格比較の対象 {competitors.length} / {MAX_COMPETITORS_PER_HOTEL} 件
              {paused.length > 0 && ` ・ 収集停止中 ${paused.length} 件`}
              {!canManage && `（編集には${ROLE_LABELS.MANAGER}以上の権限が必要です）`}
            </CardDescription>
          </div>
          {canManage && (
            <Button
              variant="outline"
              size="sm"
              className="gap-2"
              onClick={openCreate}
              disabled={atLimit || loading}
              title={atLimit ? LIMIT_REASON : undefined}
            >
              <Plus className="h-4 w-4" aria-hidden />
              競合を追加
            </Button>
          )}
        </div>
      </CardHeader>
      <CardContent className="space-y-3">
        {canManage && atLimit && !loading && (
          <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-xs text-warning">
            {LIMIT_REASON}
          </p>
        )}

        {loading ? (
          <Skeleton className="h-48 w-full" />
        ) : error ? (
          <ErrorState message={error} onRetry={load} />
        ) : competitors.length === 0 ? paused.length ? null : (
          <p className="py-8 text-center text-sm text-muted-foreground">
            競合ホテルが登録されていません。
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead>
                <tr className="border-b">
                  <th className="px-3 py-2 text-left font-medium">競合ホテル名</th>
                  <th className="px-3 py-2 text-left font-medium">カテゴリ</th>
                  <th className="px-3 py-2 text-left font-medium">住所</th>
                  <th className="px-3 py-2 text-left font-medium">OTA別URL</th>
                  <th className="px-3 py-2 text-center font-medium">操作</th>
                </tr>
              </thead>
              <tbody>
                {competitors.map((competitor) => {
                  const links = OTA_FIELDS.flatMap((field) => {
                    const url = safeExternalUrl(competitor.otaUrls?.[field.key])
                    return url ? [{ ...field, url }] : []
                  })
                  return (
                    <tr key={competitor.id} className="border-b align-top hover:bg-muted/50">
                      <td className="px-3 py-2 font-medium">{competitor.name}</td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {competitor.category ?? "-"}
                      </td>
                      <td className="px-3 py-2 text-muted-foreground">
                        {competitor.address ?? "-"}
                      </td>
                      <td className="px-3 py-2">
                        {links.length === 0 ? (
                          <span className="text-muted-foreground">未登録</span>
                        ) : (
                          <div className="flex flex-wrap gap-2">
                            {links.map((field) => (
                              <a
                                key={field.key}
                                href={field.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs text-primary hover:underline"
                              >
                                {field.label}
                                <ExternalLink className="h-3 w-3" aria-hidden />
                              </a>
                            ))}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-center">
                        <div className="flex items-center justify-center gap-1">
                          {actions(competitor)}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
        {!loading && !error && paused.length > 0 && (
          <section aria-label="収集停止中の競合ホテル" className="rounded-lg border">
            <div className="border-b bg-muted/30 px-3 py-3">
              <h4 className="text-sm font-medium">停止中の競合ホテル（{paused.length}件）</h4>
              <p className="mt-1 text-xs text-muted-foreground">料金の自動収集を停止しています。価格比較や推奨料金の計算には含まれません。</p>
            </div>
            <ul className="divide-y">
              {paused.map(c => (
                <li key={c.id} className="flex flex-wrap items-center gap-3 px-3 py-3 text-sm">
                  <span className="mr-auto">{c.name}</span>
                  <span className="shrink-0 rounded-full bg-muted px-2 py-1 text-xs text-muted-foreground">収集停止中</span>
                  {actions(c)}
                </li>
              ))}
            </ul>
          </section>
        )}
      </CardContent>

      <CompetitorDialog
        open={dialogOpen}
        onOpenChange={(open) => {
          setDialogOpen(open)
          if (!open) setEditing(null)
        }}
        competitor={editing}
        saving={saving}
        onSubmit={handleSubmit}
      />

      <ConfirmDialog
        open={toggle !== null}
        onOpenChange={open => { if (!open) setToggle(null) }}
        title={toggle?.isActive ? "収集を停止しますか？" : "収集を再開しますか？"}
        description={toggle?.isActive
          ? `「${toggle.name}」の設定と履歴を残し、次回の収集と価格比較から外します。`
          : `「${toggle?.name}」を価格比較の対象に戻します。自動収集には取得元のURLと収集処理の設定が必要です。`}
        destructive={false}
        confirmLabel={toggle?.isActive ? "停止する" : "再開する"}
        onConfirm={() => { if (toggle) void changeCollection(toggle); setToggle(null) }}
      />
      {/* 削除の確認（F-5） */}
      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(open) => {
          if (!open) setPendingDelete(null)
        }}
        title="競合ホテルを削除しますか？"
        description={
          pendingDelete
            ? `「${pendingDelete.name}」を一覧から削除します。過去の価格履歴は残りますが、収集を再開するには再登録が必要です。`
            : undefined
        }
        confirmLabel="削除する"
        onConfirm={() => {
          const target = pendingDelete
          setPendingDelete(null)
          if (target) void handleDelete(target)
        }}
      />
    </Card>
  )
}
