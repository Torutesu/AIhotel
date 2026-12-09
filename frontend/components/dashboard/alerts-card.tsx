"use client"

// アラート一覧（U-15 で dashboard-tab.tsx から分割）
// GET /dashboard/alerts の実データ。ダッシュボードは Level 5・4 のみ表示する（F-DASH-05）。
// 各カードから PATCH /dashboard/alerts/:id で確認済み・解決済みにできる（X-4）。
// 当月だけでなく先々（翌月以降）の注意点も並ぶため、対象の月を「当月」「11月（先々）」のように添える（PDF a01）。

import { useEffect, useState } from "react"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { AlertActions } from "@/components/alert-actions"
import { Skeleton } from "@/components/ui/skeleton"
import { alertLinkFor, isMonthLevelAlert, type AlertLinkTarget } from "@/lib/alert-link"
import type { AlertItem } from "@/lib/api"
import { todayJstStr } from "@/lib/date"
import { format } from "date-fns"

/**
 * アラートの対象の月の表示（純関数）。対象日の無いアラートは出さない。
 * targetDate は宿泊日・対象月の UTC 0時（API の日付）なので、先頭の "yyyy-MM" で月を決める。
 */
export function alertPeriodLabel(targetDate: string | null, today: string = todayJstStr()): { label: string; future: boolean } | null {
  if (!targetDate) return null
  const target = targetDate.slice(0, 7)
  const current = today.slice(0, 7)
  if (target === current) return { label: "当月", future: false }
  const [y, m] = target.split("-").map(Number)
  const yearPrefix = y !== Number(current.slice(0, 4)) ? `${y}年` : ""
  return target > current ? { label: `${yearPrefix}${m}月（先々）`, future: true } : { label: `${yearPrefix}${m}月`, future: false }
}

/** リンクに出す対象日（月単位のアラートは年月だけ。1日を特定の日に見せない） */
function alertDateLabel(alert: AlertItem): string {
  if (!alert.targetDate) return ""
  const [y, m, d] = alert.targetDate.slice(0, 10).split("-").map(Number)
  if (isMonthLevelAlert(alert.ruleKey)) return `${y}年${m}月`
  return format(new Date(y, m - 1, d), "yyyy/MM/dd")
}

interface AlertsCardProps {
  alerts: AlertItem[]
  loading: boolean
  onAlertNavigate?: (target: AlertLinkTarget) => void
  /** 「確認済み」「解決済み」操作の後に一覧を取り直す（X-4） */
  onAlertUpdated?: () => void
}

export function AlertsCard({ alerts, loading, onAlertNavigate, onAlertUpdated }: AlertsCardProps) {
  const [roomTypeFilter, setRoomTypeFilter] = useState("all")
  const types = Array.from(new Map(alerts.flatMap(a => a.roomType ? [[a.roomType.id, a.roomType] as const] : [])).values())
  useEffect(() => {
    if (!loading && roomTypeFilter !== "all" && roomTypeFilter !== "total" && !alerts.some(a => a.roomType?.id === roomTypeFilter)) {
      setRoomTypeFilter("all")
    }
  }, [alerts, loading, roomTypeFilter])
  const shown = alerts.filter(a => a.status !== "RESOLVED" && (roomTypeFilter === "all" || (roomTypeFilter === "total" ? !a.roomTypeId : a.roomTypeId === roomTypeFilter)))
  const highest = shown.length ? Math.max(...shown.map(a => a.level)) : null
  const alertStyleFor = (alert: AlertItem) => {
    const level = alert.level ?? (alert.severity === "RED" ? 5 : 4)
    return level === 5
      ? { label: "要対応", detail: "Level 5 / すぐに修正する", text: "text-negative", dot: "bg-negative" }
      : { label: "経過観察", detail: "Level 4 / 1週間内での経過観察が必要", text: "text-warning", dot: "bg-warning" }
  }

  return (
    <Card>
      <CardHeader className="pb-1">
        <div className="space-y-2">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">アラート{!loading && <span className="rounded-md bg-secondary px-2 py-0.5 text-xs font-medium tabular-nums">{shown.length}</span>}</CardTitle>
          <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
            当月と先々の予約・料金で、確認が必要な項目です。
          </p>
        </div>
        {!loading && types.length > 0 && <div className="flex flex-wrap items-center gap-3 py-2">
          <label className="text-xs">部屋タイプ<select aria-label="アラートの部屋タイプ" className="ml-2 h-11 rounded-md border bg-background px-2 text-sm" value={roomTypeFilter} onChange={e => setRoomTypeFilter(e.target.value)}><option value="all">ALL（全タイプ・全館）</option><option value="total">TOTAL（全館）</option>{types.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</select></label>
          <span className="text-xs text-muted-foreground" role="status">{highest ? `最高 Level ${highest}` : "該当なし"}</span>
        </div>}
      </CardHeader>
      <CardContent className="pt-0">
        {loading ? (
          <div className="space-y-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {roomTypeFilter === "all" ? "現在、対応が必要なアラート（Level 5・4）はありません。" : "選択した部屋タイプには、対応が必要なアラートはありません。"}
          </p>
        ) : (
          <ul className="max-h-[320px] overflow-y-auto overscroll-contain divide-y divide-border border-t border-border" aria-label="対応が必要なアラート" tabIndex={0}>
            {shown.map((alert) => {
              const style = alertStyleFor(alert)
              // 対象日・対象月の年月で遷移する（先々のアラートを今月の画面で開かない）
              const link = alertLinkFor(alert)
              const period = alertPeriodLabel(alert.targetDate)
              return (
                <li key={alert.id} className="py-4 first:pt-4 last:pb-0">
                  <div className="mb-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    <span className={`inline-flex items-center gap-1.5 font-medium ${style.text}`} title={style.detail}>
                      <span className={`h-1.5 w-1.5 rounded-full ${style.dot}`} aria-hidden />
                      {style.label}
                    </span>
                    <span className="text-muted-foreground">{alert.roomType?.name ?? "全館"}</span>
                    {period && <span className="text-muted-foreground">{period.label}</span>}
                    {link && (
                      <button
                        onClick={() => onAlertNavigate?.(link)}
                        className="rounded-sm text-muted-foreground underline decoration-border underline-offset-4 hover:text-foreground hover:decoration-current focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        {alertDateLabel(alert)}{` (${link.label})`}
                      </button>
                    )}
                  </div>
                  <h3 className="text-sm font-medium leading-relaxed">{alert.title}</h3>
                  <p className="mt-1 text-sm leading-relaxed text-muted-foreground">{alert.message}</p>
                  <div className="mt-2">
                    <AlertActions alert={alert} onUpdated={() => onAlertUpdated?.()} />
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
