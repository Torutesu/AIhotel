"use client"

// アラート一覧（U-15 で dashboard-tab.tsx から分割）
// GET /dashboard/alerts の実データ。ダッシュボードは Level 5・4 のみ表示する（F-DASH-05）。
// 各カードから PATCH /dashboard/alerts/:id で確認済み・解決済みにできる（X-4）。
// 当月だけでなく先々（翌月以降）の注意点も並ぶため、対象の月を「当月」「11月（先々）」のように添える（PDF a01）。

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { AlertActions } from "@/components/alert-actions"
import { Skeleton } from "@/components/ui/skeleton"
import { alertLinkFor, isMonthLevelAlert, type AlertLinkTarget } from "@/lib/alert-link"
import type { AlertItem } from "@/lib/api"
import { todayJstStr } from "@/lib/date"
import { cn } from "@/lib/utils"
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
  const alertLevelStyles: Record<number, { border: string; bg: string; dot: string; label: string; text: string }> = {
    5: {
      border: "border-negative",
      bg: "bg-negative/5",
      dot: "bg-negative",
      label: "Level 5 / すぐに修正する",
      text: "text-negative",
    },
    4: {
      border: "border-warning",
      bg: "bg-warning/5",
      dot: "bg-warning",
      label: "Level 4 / 1週間内での経過観察が必要",
      text: "text-warning",
    },
  }

  // level未設定の旧データはseverityから補完する
  const resolveAlertLevel = (alert: AlertItem): number =>
    alert.level ?? (alert.severity === "RED" ? 5 : 4)

  const alertStyleFor = (alert: AlertItem) => {
    const level = resolveAlertLevel(alert)
    return (
      alertLevelStyles[level] ?? {
        border: "border-border",
        bg: "bg-muted/50",
        dot: "bg-muted-foreground",
        label: `Level ${level}`,
        text: "text-muted-foreground",
      }
    )
  }

  return (
    <Card>
      <CardHeader className="pb-1">
        <div className="space-y-2">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">アラート{!loading && <span className="rounded-md bg-secondary px-2 py-0.5 text-xs font-medium tabular-nums">{alerts.length}</span>}</CardTitle>
          <p className="max-w-3xl text-xs leading-relaxed text-muted-foreground">
            当月と先々の重要な注意点（Level 5・4）です。「解決済み」で一覧から外れ、「確認済み」は残ります。
          </p>
        </div>
      </CardHeader>
      <CardContent className="pt-0">
        {loading ? (
          <div className="space-y-3">
            <Skeleton className="h-16 w-full" />
            <Skeleton className="h-16 w-full" />
          </div>
        ) : alerts.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            現在、対応が必要なアラート（Level 5・4）はありません。
          </p>
        ) : (
          <div className="grid gap-3 xl:grid-cols-2">
            {alerts.map((alert) => {
              const style = alertStyleFor(alert)
              // 対象日・対象月の年月で遷移する（先々のアラートを今月の画面で開かない）
              const link = alertLinkFor(alert)
              const period = alertPeriodLabel(alert.targetDate)
              return (
                <div key={alert.id} className={`rounded-lg border border-l-[3px] ${style.border} ${style.bg} p-4`}>
                  <div className="flex items-start gap-2">
                    <div className={`w-2 h-2 rounded-full ${style.dot} mt-1.5 flex-shrink-0`}></div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <span className={`text-xs font-semibold ${style.text}`}>{style.label}</span>
                        {period && (
                          <span
                            className={cn(
                              "rounded-full border px-2 py-px text-[11px]",
                              period.future ? "border-primary/40 bg-primary/5 text-primary" : "text-muted-foreground",
                            )}
                          >
                            {period.label}
                          </span>
                        )}
                        {link && (
                          <button
                            onClick={() => onAlertNavigate?.(link)}
                            className="text-xs text-primary hover:underline hover:text-[color:var(--cyan-edge)] transition-colors"
                          >
                            {alertDateLabel(alert)}
                            {` (${link.label})`}
                          </button>
                        )}
                      </div>
                      <p className="text-sm leading-relaxed text-foreground">
                        {alert.title}: {alert.message}
                      </p>
                      {/* 確認済み・解決済みの操作（X-4） */}
                      <div className="mt-3">
                        <AlertActions alert={alert} onUpdated={() => onAlertUpdated?.()} />
                      </div>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </CardContent>
    </Card>
  )
}
