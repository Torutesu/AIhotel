"use client"
import { BookingComparisonSection } from "@/components/dashboard/booking-comparison-section"

import { PageHeading } from "@/components/page-heading"

// ダッシュボードタブ（U-15 で各セクションを components/dashboard/* へ分割したコンテナ）
//
// 実データ: GET /dashboard/kpi・/dashboard/alerts・/dashboard/ai-summary・
//           /dashboard/kpi/comparison・/hotels・/daily/booking-curve（月間ブッキングカーブ — 2026-10）
// サンプル表示: 在庫表（PMS連携・残室推移の記録が未実装）

import { useCallback, useEffect, useState } from "react"
import { toast } from "sonner"

import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { ErrorCard } from "@/components/error-state"
import { LabeledMonthPicker } from "@/components/month-picker"
import { usePeriod } from "@/components/app-state-provider"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { AlertsCard } from "@/components/dashboard/alerts-card"
import { AiSummaryCard } from "@/components/dashboard/ai-summary-card"
import { KpiComparisonSection } from "@/components/dashboard/kpi-comparison-section"
import { KpiProgressSection, ALL_KPI_KEYS } from "@/components/dashboard/kpi-progress-section"
import { InventoryTableCard } from "@/components/dashboard/inventory-table-card"
import { BookingCurveMonthCard } from "@/components/dashboard/booking-curve-month-card"
import { SetupChecklistCard } from "@/components/onboarding/setup-checklist-card"
import { ForecastReadinessCard } from "@/components/onboarding/forecast-readiness-card"
import { api, ApiClientError, type AiSummary, type AlertItem, type DashboardKpi } from "@/lib/api"
import type { AlertLinkTarget } from "@/lib/alert-link"

interface DashboardTabProps {
  /** アラートからの画面遷移（F-4: resolveAlertLink で解決済みの遷移先を渡す） */
  onAlertNavigate?: (target: AlertLinkTarget) => void
}

/**
 * ダッシュボードに表示するアラートの最小レベル（F-DASH-05）。
 * 重要度は1〜5の5段階で管理し、ダッシュボードにはLevel 5・4のみを表示する。
 * Level 3以下は画面に出さない（2026-10: 分析タブのアラート欄は不要との指示で外した）。
 */
const DASHBOARD_MIN_ALERT_LEVEL = 4

const NO_ALERTS: AlertItem[] = []

/**
 * 上部（アラート・AI解説）の取得結果。どのホテルのデータかを持たせ、後から届いたアラートの混入を防ぐ。
 * 対象年月には連動しない（PDF a01: 当月に加えて先々も知らせる）ため、KPI とは別に取得する
 */
interface NoticesData {
  hotelId: string
  alerts: AlertItem[]
  aiSummary: AiSummary | null
}

/** 設定タブでの保存を同じ画面のダッシュボードへ即時反映するためのイベント名（#51-2） */
const PREFERENCES_UPDATED_EVENT = "preferencesUpdated"

export function DashboardTab({ onAlertNavigate }: DashboardTabProps) {
  const { hotelId, hotel } = useAuth()
  // 対象年月は全タブ共有（URL の ?year=&month= と同期 — U-8）
  const { year, month, periodMonth, setPeriodMonth } = usePeriod()

  // 伸び率の高いサイトの表示/非表示（設定タブから制御）
  const [showTopSitesSection, setShowTopSitesSection] = useState(false)
  // 設定タブで選択されたKPI表示項目（利用者・施設ごと。未保存なら全項目）
  const [visibleKpiKeys, setVisibleKpiKeys] = useState<string[]>([...ALL_KPI_KEYS])


  // 表示設定はサーバ保存（#51-2）。端末やブラウザを変えても同じ表示になる。
  // 取得に失敗しても画面は既定値で表示する（表示設定のためにダッシュボード全体を
  // エラーにはしない）。
  useEffect(() => {
    if (!hotelId) return
    let cancelled = false

    const loadPreferences = async () => {
      try {
        const { dashboard } = await api.getPreferences(hotelId)
        if (cancelled) return
        setShowTopSitesSection(dashboard.showTopSitesSection)
        const valid = dashboard.kpiItems.filter((k) =>
          ALL_KPI_KEYS.includes(k as (typeof ALL_KPI_KEYS)[number]),
        )
        setVisibleKpiKeys(valid.length > 0 ? valid : [...ALL_KPI_KEYS])
      } catch {
        if (cancelled) return
        setShowTopSitesSection(false)
        setVisibleKpiKeys([...ALL_KPI_KEYS])
      }
    }

    loadPreferences()
    window.addEventListener(PREFERENCES_UPDATED_EVENT, loadPreferences)
    return () => {
      cancelled = true
      window.removeEventListener(PREFERENCES_UPDATED_EVENT, loadPreferences)
    }
  }, [hotelId])

  // 上部: アラート・AI解説。ホテルが変わったときだけ取り直す（対象年月を変えても消えない・取り直さない）
  const {
    data: notices,
    loading: noticesLoading,
    error: noticesError,
    reload: reloadNotices,
    setData: setNotices,
  } = useApiQuery<NoticesData>(
    hotelId
      ? async () => {
          const [alerts, aiSummary] = await Promise.all([
            // ダッシュボードはLevel 5・4のみ表示（F-DASH-05）
            api.alerts(hotelId, DASHBOARD_MIN_ALERT_LEVEL),
            api.aiSummary(hotelId),
          ])
          return { hotelId, alerts, aiSummary }
        }
      : null,
    [hotelId],
    "アラート・AI解説の取得に失敗しました",
  )
  // 下部: 対象年月の KPI。ホテル・年月を切り替えた直後に前の条件のレスポンスが遅れて返っても使わない（#91）
  const {
    data: kpi,
    loading: kpiLoading,
    error: kpiError,
    reload: reloadKpi,
  } = useApiQuery<DashboardKpi>(
    hotelId ? () => api.dashboardKpi(hotelId, year, month) : null,
    [hotelId, year, month],
    "対象年月の実績の取得に失敗しました",
  )
  const alerts = notices?.alerts ?? NO_ALERTS
  const aiSummary = notices?.aiSummary ?? null
  // 客室数は認証コンテキストが持つ選択中のホテルから取る（一覧 API を取り直さない）
  const totalRooms = hotel?.totalRooms ?? null

  /** アラートの状態変更後にアラートだけ取り直す（X-4。画面全体の再取得は不要） */
  const reloadAlerts = useCallback(async () => {
    if (!hotelId) return
    try {
      const next = await api.alerts(hotelId, DASHBOARD_MIN_ALERT_LEVEL)
      // 取り直している間にホテルが切り替わっていたら捨てる
      setNotices((prev) => (prev && prev.hotelId === hotelId ? { ...prev, alerts: next } : prev))
    } catch (err) {
      toast.error(
        err instanceof ApiClientError ? err.message : "アラートの再取得に失敗しました",
      )
    }
  }, [hotelId, setNotices])

  if (!hotelId) {
    return (
      <div className="p-4">
        <p className="text-sm text-muted-foreground">ホテル情報を読み込んでいます...</p>
      </div>
    )
  }

  return (
    <div className="workspace-page">
      {/* 初期設定の必須項目が揃うまで出す（#13） */}
      <SetupChecklistCard />
      {/* 予測の準備状況（D-13）。準備完了でないときだけ出す */}
      <ForecastReadinessCard hideWhenFull />
      <div className="space-y-6">
        {/* 上部は現在〜先々のお知らせ（PDF a01）: ホテル名・客室数・アラート・AI解説。対象年月には連動しない */}
        <PageHeading title={hotel?.name ?? "ダッシュボード"} eyebrow="ダッシュボード" actions={totalRooms != null ? <div className="flex items-baseline gap-2 rounded-lg border bg-card px-4 py-2"><span className="text-xs text-muted-foreground">客室数</span><span className="text-xl font-semibold tabular-nums">{totalRooms.toLocaleString()}<span className="ml-1 text-xs font-normal text-muted-foreground">室</span></span></div> : undefined} />

        {noticesError ? (
          <ErrorCard message={noticesError} onRetry={reloadNotices} />
        ) : (
          <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]">
            <AlertsCard
              alerts={alerts}
              loading={noticesLoading}
              onAlertNavigate={onAlertNavigate}
              onAlertUpdated={() => void reloadAlerts()}
            />

            <AiSummaryCard summary={aiSummary} loading={noticesLoading} />
          </div>
        )}

        {/* ここから下は指定した月（PDF a01）。対象年月（全タブ共有・URL同期）を変えると、
            稼働・ADR月間推移・月初比較・日付比較・KPI進捗・在庫表が同じ月に切り替わる。既定は当月 */}
        <section aria-label="対象年月の数値" className="space-y-6 border-t pt-6">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border bg-card p-4">
            <LabeledMonthPicker
              id="dashboard-period"
              label="対象年月"
              value={periodMonth}
              onChange={setPeriodMonth}
            />
            <p className="text-xs text-muted-foreground">
              ここから下は対象年月の数値です。グラフ・比較・KPI・在庫表が、選んだ月に切り替わります。
            </p>
          </div>

          {/* 稼働・ADR月間推移（PDF a01・xlsx DB01: 左軸＝室数・右軸＝ADR の積み上げ折れ線 — GET /daily/booking-curve） */}
          <BookingCurveMonthCard year={year} month={month} />

          {/* 対象年月の実績が取れないときは、実績を使う 月初比較・日付比較・KPI進捗 の代わりにエラーと再試行を出す */}
          {kpiError && <ErrorCard message={kpiError} onRetry={reloadKpi} />}

          {/* 月初比較・日付比較（U-5 — GET /dashboard/kpi/comparison） */}
          {!kpiError && <BookingComparisonSection year={year} month={month} />}
          {!kpiError && <KpiComparisonSection year={year} month={month} summary={kpi?.summary ?? null} />}

          {/* 伸び率の高いサイト上位3件（設定で有効化された場合のみ・対応APIなし） */}
          {showTopSitesSection && (
            <Card>
              <CardHeader className="pb-1">
                <CardTitle className="text-base font-medium">伸び率の高いサイト上位3件</CardTitle>
              </CardHeader>
              <CardContent className="pt-0">
                <p className="text-sm text-muted-foreground">この機能は今後提供予定です。</p>
              </CardContent>
            </Card>
          )}

          {!kpiError && (
            <KpiProgressSection
              hotelId={hotelId}
              kpi={kpi}
              loading={kpiLoading}
              year={year}
              month={month}
              visibleKpiKeys={visibleKpiKeys}
            />
          )}

          <InventoryTableCard totalRooms={totalRooms} year={year} month={month} />
        </section>
      </div>
    </div>
  )
}
