"use client"

// 連携キー（#141 — 受け口の最小版）。管理者・運営だけ。
// ホテルの PC の取得プログラムが、人のログインなしでデータを送るための鍵を発行・失効させる。
// 鍵は1つのホテルにだけ効き、データの取り込みしかできない。鍵そのものは発行した直後に1回だけ表示する。

import { useState } from "react"
import { KeyRound, Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Skeleton } from "@/components/ui/skeleton"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, ApiClientError, type IntegrationKeySummary, type IssuedIntegrationKey } from "@/lib/api"

const SELECT_CLASS = "h-9 w-full rounded-md border border-input bg-background px-3 text-sm"

/** 有効期限の選択肢（日数。空は期限なし） */
const EXPIRY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "", label: "期限なし（失効させるまで）" },
  { value: "30", label: "30日" },
  { value: "90", label: "90日" },
  { value: "365", label: "1年" },
]

const formatDateTime = (iso: string | null) =>
  iso ? new Date(iso).toLocaleString("ja-JP", { timeZone: "Asia/Tokyo" }) : "—"

/** 鍵の状態（失効・期限切れ・有効） */
export function integrationKeyState(key: IntegrationKeySummary, now: Date = new Date()): "revoked" | "expired" | "active" {
  if (key.revokedAt) return "revoked"
  if (key.expiresAt && new Date(key.expiresAt) <= now) return "expired"
  return "active"
}

const STATE_LABELS = { revoked: "失効", expired: "期限切れ", active: "有効" } as const

export function IntegrationKeySection() {
  const { hotelId } = useAuth()
  const { data, loading, error, reload } = useApiQuery<IntegrationKeySummary[]>(
    hotelId ? () => api.integrationKeys(hotelId) : null,
    [hotelId],
    "連携キーの一覧を取得できませんでした",
  )
  const [name, setName] = useState("")
  const [expiry, setExpiry] = useState("")
  const [issuing, setIssuing] = useState(false)
  const [issued, setIssued] = useState<IssuedIntegrationKey | null>(null)
  const [copied, setCopied] = useState(false)
  const [revokeTarget, setRevokeTarget] = useState<IntegrationKeySummary | null>(null)

  const issue = async () => {
    if (!hotelId || !name.trim()) return
    setIssuing(true)
    try {
      const result = await api.createIntegrationKey(hotelId, name.trim(), expiry ? Number(expiry) : undefined)
      setIssued(result)
      setCopied(false)
      setName("")
      setExpiry("")
      reload()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "連携キーを発行できませんでした")
    } finally {
      setIssuing(false)
    }
  }

  const revoke = async (target: IntegrationKeySummary) => {
    if (!hotelId) return
    try {
      await api.revokeIntegrationKey(hotelId, target.id)
      toast.success(`「${target.name}」の連携キーを失効させました`)
      reload()
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "連携キーを失効させられませんでした")
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <KeyRound className="h-4 w-4" aria-hidden />
          連携キー（DGAP・PMS／CMデータ自動取得アプリ）
        </CardTitle>
        <CardDescription>
          ホテルに置く取得用の PC が、人のログインなしでデータを送るための鍵です。鍵はこのホテルにだけ効き、データの取り込みしかできません。
          鍵は発行した直後に1回だけ表示します。PC を入れ替えたときや、鍵が漏れたおそれがあるときは、失効させて発行し直してください。
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid gap-3 sm:grid-cols-[1fr_12rem_auto] sm:items-end">
          <div className="space-y-1">
            <Label htmlFor="integration-key-name">名前</Label>
            <Input
              id="integration-key-name"
              placeholder="例: フロント事務所の取得PC"
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1">
            <Label htmlFor="integration-key-expiry">有効期限</Label>
            <select
              id="integration-key-expiry"
              className={SELECT_CLASS}
              value={expiry}
              onChange={(e) => setExpiry(e.target.value)}
            >
              {EXPIRY_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
          <Button onClick={issue} disabled={!hotelId || !name.trim() || issuing}>
            {issuing && <Loader2 className="mr-2 h-4 w-4 animate-spin" aria-hidden />}
            発行
          </Button>
        </div>

        {loading ? (
          <Skeleton className="h-20 w-full" />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : !data || data.length === 0 ? (
          <p className="text-sm text-muted-foreground">このホテルの連携キーはまだありません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b text-left text-xs text-muted-foreground">
                  <th className="py-2 pr-3 font-normal">名前</th>
                  <th className="py-2 pr-3 font-normal">鍵の先頭</th>
                  <th className="py-2 pr-3 font-normal">状態</th>
                  <th className="py-2 pr-3 font-normal">最後に受信</th>
                  <th className="py-2 pr-3 font-normal">有効期限</th>
                  <th className="py-2 pr-3 font-normal">発行日時</th>
                  <th className="py-2 font-normal" />
                </tr>
              </thead>
              <tbody>
                {data.map((key) => {
                  const state = integrationKeyState(key)
                  return (
                    <tr key={key.id} className="border-b last:border-0">
                      <td className="py-2 pr-3">{key.name}</td>
                      <td className="py-2 pr-3 font-mono text-xs">{key.keyPrefix}…</td>
                      <td className="py-2 pr-3">{STATE_LABELS[state]}</td>
                      <td className="py-2 pr-3 text-xs">
                        {formatDateTime(key.lastUsedAt)}
                        {key.lastUsedIp && <span className="ml-1 font-mono text-muted-foreground">（{key.lastUsedIp}）</span>}
                      </td>
                      <td className="py-2 pr-3 text-xs">{key.expiresAt ? formatDateTime(key.expiresAt) : "なし"}</td>
                      <td className="py-2 pr-3 text-xs">{formatDateTime(key.createdAt)}</td>
                      <td className="py-2 text-right">
                        {state === "active" && (
                          <Button variant="outline" size="sm" onClick={() => setRevokeTarget(key)}>
                            失効
                          </Button>
                        )}
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
        )}
      </CardContent>

      <Dialog open={!!issued} onOpenChange={(open) => { if (!open) setIssued(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>連携キーを発行しました</DialogTitle>
            <DialogDescription>
              「{issued?.name}」の鍵です。取得用の PC に設定してください。この画面を閉じると、鍵は二度と表示されません。
              メールやチャットには貼らず、PC に直接入力してください。
            </DialogDescription>
          </DialogHeader>
          <p className="break-all rounded border p-3 font-mono text-sm" data-testid="issued-integration-key">
            {issued?.key}
          </p>
          <Button
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(issued!.key)
                setCopied(true)
              } catch {
                toast.error("コピーできません。鍵を選択してコピーしてください")
              }
            }}
          >
            {copied ? "コピーしました" : "鍵をコピー"}
          </Button>
        </DialogContent>
      </Dialog>

      <ConfirmDialog
        open={!!revokeTarget}
        onOpenChange={(open) => { if (!open) setRevokeTarget(null) }}
        title="連携キーを失効させますか？"
        description={`「${revokeTarget?.name ?? ""}」の鍵はすぐに使えなくなり、この鍵で送っている PC は止まります。元には戻せません。`}
        confirmLabel="失効させる"
        onConfirm={() => {
          if (revokeTarget) void revoke(revokeTarget)
          setRevokeTarget(null)
        }}
      />
    </Card>
  )
}
