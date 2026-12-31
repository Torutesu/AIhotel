"use client"

// 監査ログ（管理者・運営 — #89 / GET /audit-logs）
// テナント内の操作履歴を新しい順に表示する。ログイン失敗・アカウントのロック・
// トークンの再利用検知など、不正アクセスの兆候もここで確認する。

import { useRef, useState } from "react"
import { Loader2 } from "lucide-react"
import { toast } from "sonner"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorState } from "@/components/error-state"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { api, ApiClientError, type AuditLogItem, type TenantSummary } from "@/lib/api"

/** 操作の種類の表示名。未知の値はそのまま出す */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  CREATE: "作成",
  UPDATE: "更新",
  DELETE: "削除",
  LOGIN: "ログイン",
  LOGOUT: "ログアウト",
  LOGIN_FAILED: "ログイン失敗",
  ACCOUNT_LOCKED: "アカウントのロック",
  TOKEN_REUSE_DETECTED: "トークンの再利用を検知",
  PASSWORD_CHANGED: "パスワード変更",
  PASSWORD_EXPIRED: "パスワードの期限切れ",
  PASSWORD_RESET: "一時パスワードの発行",
  // 多要素認証（21-3・23-2）
  MFA_ENABLED: "多要素認証の有効化",
  MFA_DISABLED: "多要素認証の無効化",
  MFA_RESET: "多要素認証の解除（管理者）",
  MFA_RECOVERY_CODE_USED: "回復コードでのログイン",
  MFA_RECOVERY_CODES_REGENERATED: "回復コードの再発行",
  // 運営（サービス提供側）がこのホテルのデータを開いた（1時間・画面の領域ごとに1回 — 要件書 I-5）
  VIEW: "運営の閲覧",
  USAGE: "利用状況の計測",
}

/** 注意を向けるべき操作 */
const WARNING_ACTIONS = new Set(["LOGIN_FAILED", "ACCOUNT_LOCKED", "TOKEN_REUSE_DETECTED", "MFA_RESET", "MFA_RECOVERY_CODE_USED"])

const ALL_ACTIONS = "__all__"

type AuditScope = "current" | "tenant" | "platform"

export function AuditLogSection() {
  const { hotelId, user } = useAuth()
  const isPlatformAdmin = user?.role === "PLATFORM_ADMIN"
  const [scope, setScope] = useState<AuditScope>("current")
  const [tenantId, setTenantId] = useState("")
  const [action, setAction] = useState(ALL_ACTIONS)
  const [from, setFrom] = useState("")
  const [to, setTo] = useState("")
  const [more, setMore] = useState<AuditLogItem[]>([])
  const [cursor, setCursor] = useState<string | null>(null)
  const [loadingMore, setLoadingMore] = useState(false)

  // ホテルが1件も無い初期状態では「このホテルのテナント」を選べないので、運営・テナント外を開く
  const effectiveScope: AuditScope = isPlatformAdmin && !hotelId && scope === "current" ? "platform" : scope

  const tenantsQuery = useApiQuery<TenantSummary[]>(
    isPlatformAdmin && effectiveScope === "tenant" ? () => api.tenants(true) : null,
    [isPlatformAdmin, effectiveScope],
    "テナントの取得に失敗しました",
  )
  const tenants = tenantsQuery.data ?? []

  const filters = { action: action === ALL_ACTIONS ? undefined : action, from: from || undefined, to: to || undefined }
  const usesCurrentTenant = !isPlatformAdmin || effectiveScope === "current"
  const needsTenantChoice = isPlatformAdmin && effectiveScope === "tenant"
  const canQuery = usesCurrentTenant ? Boolean(hotelId) : needsTenantChoice ? Boolean(tenantId) : true

  const { data, loading, error, reload } = useApiQuery(
    canQuery
      ? async () => {
          const page = usesCurrentTenant
            ? await api.auditLogs({ hotelId: hotelId!, ...filters })
            : await api.platformAuditLogs({ tenantId: needsTenantChoice ? tenantId : undefined, ...filters })
          setMore([])
          setCursor(page.nextCursor)
          return page.items
        }
      : null,
    [hotelId, action, from, to, effectiveScope, tenantId, isPlatformAdmin],
    "監査ログの取得に失敗しました",
  )
  const items = [...(data ?? []), ...more]

  // 絞り込みを変えたあとに届いた前の条件の続きを、新しい一覧に混ぜない
  const queryKey = JSON.stringify([hotelId, filters, effectiveScope, tenantId])
  const latestQueryKey = useRef(queryKey)
  latestQueryKey.current = queryKey

  const loadMore = async () => {
    if (!cursor || !canQuery) return
    setLoadingMore(true)
    try {
      const page = usesCurrentTenant
        ? await api.auditLogs({ hotelId: hotelId!, ...filters, cursor })
        : await api.platformAuditLogs({ tenantId: needsTenantChoice ? tenantId : undefined, ...filters, cursor })
      if (latestQueryKey.current !== queryKey) return
      setMore((prev) => [...prev, ...page.items])
      setCursor(page.nextCursor)
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "監査ログの取得に失敗しました")
    } finally {
      setLoadingMore(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>監査ログ</CardTitle>
        <CardDescription>
          このテナントでの操作履歴です。ログイン失敗・アカウントのロック・トークンの再利用の検知も記録されます。
          {isPlatformAdmin && "運営はテナントに属さない記録や、ホテルが無いテナントの記録も確認できます。"}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          {isPlatformAdmin && (
            <>
              <div className="space-y-1">
                <span className="text-xs font-medium">記録の範囲</span>
                <div role="group" aria-label="記録の範囲" className="flex flex-wrap gap-1">
                  {(
                    [
                      ["current", "このホテルのテナント"],
                      ["tenant", "テナントを指定"],
                      ["platform", "運営・テナント外"],
                    ] as const
                  )
                    .filter(([value]) => value !== "current" || hotelId)
                    .map(([value, label]) => (
                      <Button
                        key={value}
                        type="button"
                        size="sm"
                        variant={effectiveScope === value ? "default" : "outline"}
                        className="h-8 px-2 text-xs"
                        aria-pressed={effectiveScope === value}
                        onClick={() => setScope(value)}
                      >
                        {label}
                      </Button>
                    ))}
                </div>
              </div>
              {effectiveScope === "tenant" && (
                <div className="space-y-1">
                  <Label htmlFor="audit-tenant" className="text-xs">テナント</Label>
                  <Select value={tenantId} onValueChange={setTenantId}>
                    <SelectTrigger id="audit-tenant" className="h-8 w-56 text-xs">
                      <SelectValue placeholder="テナントを選択" />
                    </SelectTrigger>
                    <SelectContent>
                      {tenants.map((tenant) => (
                        <SelectItem key={tenant.id} value={tenant.id}>
                          {tenant.name}（{tenant.code}）
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {tenantsQuery.error && <p className="text-xs text-destructive">{tenantsQuery.error}</p>}
                </div>
              )}
            </>
          )}
          <div className="space-y-1">
            <Label htmlFor="audit-action" className="text-xs">操作</Label>
            <Select value={action} onValueChange={setAction}>
              <SelectTrigger id="audit-action" className="h-8 w-48 text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_ACTIONS}>すべて（利用計測を除く）</SelectItem>
                {Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => (
                  <SelectItem key={value} value={value}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1">
            <Label htmlFor="audit-from" className="text-xs">開始日</Label>
            <Input id="audit-from" type="date" className="h-8 w-40 text-xs" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="audit-to" className="text-xs">終了日</Label>
            <Input id="audit-to" type="date" className="h-8 w-40 text-xs" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>

        {loading ? (
          <Skeleton className="h-40 w-full" />
        ) : error ? (
          <ErrorState message={error} onRetry={reload} />
        ) : needsTenantChoice && !tenantId ? (
          <p className="py-6 text-center text-sm text-muted-foreground">テナントを選択してください。</p>
        ) : items.length === 0 ? (
          <p className="py-6 text-center text-sm text-muted-foreground">条件に合う記録はありません。</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-xs">
              <thead>
                <tr className="border-b text-left text-muted-foreground">
                  <th className="py-2 pr-3 font-medium">日時</th>
                  <th className="py-2 pr-3 font-medium">操作</th>
                  <th className="py-2 pr-3 font-medium">対象</th>
                  <th className="py-2 pr-3 font-medium">ユーザー</th>
                  <th className="py-2 font-medium">IP アドレス</th>
                </tr>
              </thead>
              <tbody>
                {items.map((log) => (
                  <tr key={log.id} className="border-b last:border-0">
                    <td className="whitespace-nowrap py-2 pr-3">{new Date(log.createdAt).toLocaleString("ja-JP")}</td>
                    <td className="py-2 pr-3">
                      <Badge variant={WARNING_ACTIONS.has(log.action) ? "destructive" : "outline"} className="text-[10px]">
                        {AUDIT_ACTION_LABELS[log.action] ?? log.action}
                      </Badge>
                    </td>
                    <td className="py-2 pr-3 text-muted-foreground">{log.entity}</td>
                    <td className="py-2 pr-3">{log.user ? `${log.user.name}（${log.user.email}）` : "—"}</td>
                    <td className="py-2 font-mono text-muted-foreground">{log.ipAddress ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {cursor && (
              <Button variant="outline" size="sm" className="mt-3 gap-2" disabled={loadingMore} onClick={() => void loadMore()}>
                {loadingMore && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />}
                さらに読み込む
              </Button>
            )}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
