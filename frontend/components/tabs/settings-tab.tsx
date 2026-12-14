"use client"

import { PageHeading } from "@/components/page-heading"

// 設定タブ（U-11 / U-12 / U-15）
//
// 保存先が無い（＝入力しても捨てられる）設定は置かない方針。
//  - ホテル情報・料金ランク: バックエンドに保存（各カードが担当）
//  - テーマ: next-themes が localStorage に保存し、実際に画面へ反映される
//  - ダッシュボード表示設定 / KPI表示項目: バックエンドに保存し（#51-2）、
//    どの端末・ブラウザからでも同じ表示になる
// 以前あった「表示設定（言語・日付形式・通貨・数値形式）」「通知設定」「システム設定」は
// 保存も反映もされない見せかけの設定だったため撤去した。

import { useCallback, useEffect, useState } from "react"
import { useTheme } from "next-themes"
import { Save } from "lucide-react"
import { toast } from "sonner"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Separator } from "@/components/ui/separator"
import { Switch } from "@/components/ui/switch"
import { useAuth } from "@/components/auth-provider"
import { ErrorCard } from "@/components/error-state"
import { api, ApiClientError } from "@/lib/api"
import { HotelSettingsCard } from "@/components/settings/hotel-settings-card"
import { ForecastReadinessCard } from "@/components/onboarding/forecast-readiness-card"
import { HotelSetupToolsSection } from "@/components/settings/hotel-setup-tools-section"
import { PriceRankSection } from "@/components/settings/price-rank-section"
import { BudgetSection } from "@/components/settings/budget-section"
import { DailyBudgetSection } from "@/components/settings/daily-budget-section"
import { CompetitorSection } from "@/components/settings/competitor-section"
import { CompetitorFetchStatusSection } from "@/components/settings/competitor-fetch-status-section"
import { UserManagementSection } from "@/components/settings/user-management-section"
import { HotelManagementSection } from "@/components/settings/hotel-management-section"
import { RoomTypeSection } from "@/components/settings/room-type-section"
import { RoomClosureSection } from "@/components/settings/room-closure-section"
import { GroupBookingSection } from "@/components/settings/group-booking-section"
import { SalesChannelSection } from "@/components/settings/sales-channel-section"
import { DayClassSection } from "@/components/settings/day-class-section"
import { TenantManagementSection } from "@/components/settings/tenant-management-section"
import { OperatorAccountsSection } from "@/components/settings/operator-accounts-section"
import { TrialManagementSection } from "@/components/settings/trials/trial-management-section"
import { DailyDataImportSection } from "@/components/settings/daily-data-import-section"
import { DailyRoomDataImportSection } from "@/components/settings/daily-room-data-import-section"
import { OtaChannelDataImportSection } from "@/components/settings/ota-channel-data-import-section"
import { ReviewScoresImportSection } from "@/components/settings/review-scores-import-section"
import {
  BookingCurveImportSection,
  CompetitorPriceImportSection,
  OtbImportSection,
  ReservationImportSection,
} from "@/components/settings/external-data-import-sections"
import { AccountSecurityCard } from "@/components/settings/account-security-card"
import { AuditLogSection } from "@/components/settings/audit-log-section"
import { IpRestrictionSection } from "@/components/settings/ip-restriction-section"
import { IntegrationKeySection } from "@/components/settings/integration-key-section"
import { IntegrationRunsSection } from "@/components/settings/integration-runs-section"
import { canManage } from "@shared/types"
import { StrategyWeightsCard } from "@/components/pricing/strategy-weights-card"
import { StrategyGuardrailsCard } from "@/components/pricing/strategy-guardrails-card"

// ダッシュボードKPI進捗表に表示する指標（施設ごとに選択可能。F-DASH-01）
const DASHBOARD_KPI_ITEMS = [
  { key: "roomRevenue", label: "室料売上" },
  { key: "soldRooms", label: "販売室数" },
  { key: "adr", label: "ADR" },
  { key: "occupancyRate", label: "稼働率" },
  { key: "revPar", label: "REV-Per" },
  { key: "guests", label: "宿泊人数" },
  { key: "dor", label: "DOR" },
  { key: "guestUnitPrice", label: "客単価" },
] as const

const ALL_DASHBOARD_KPI_KEYS: string[] = DASHBOARD_KPI_ITEMS.map((item) => item.key)

/** 保存を同じ画面のダッシュボードへ即時反映するためのイベント名（#51-2） */
const PREFERENCES_UPDATED_EVENT = "preferencesUpdated"

export function SettingsTab() {
  const { hotelId, user } = useAuth()
  const { theme, setTheme } = useTheme()
  // next-themes はマウント後にしか実際のテーマを知らないため、SSRとの不一致を避ける
  const [mounted, setMounted] = useState(false)
  useEffect(() => setMounted(true), [])

  // ダッシュボード表示設定（サーバ保存。ダッシュボードが読み取る — #51-2）
  const [showTopSitesSection, setShowTopSitesSection] = useState(false)
  const [dashboardKpiItems, setDashboardKpiItems] = useState<string[]>(ALL_DASHBOARD_KPI_KEYS)
  const [preferencesLoading, setPreferencesLoading] = useState(true)
  const [preferencesError, setPreferencesError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  const loadPreferences = useCallback(async () => {
    if (!hotelId) return
    setPreferencesLoading(true)
    setPreferencesError(null)
    try {
      const { dashboard } = await api.getPreferences(hotelId)
      setShowTopSitesSection(dashboard.showTopSitesSection)
      const valid = dashboard.kpiItems.filter((k) => ALL_DASHBOARD_KPI_KEYS.includes(k))
      setDashboardKpiItems(valid.length > 0 ? valid : ALL_DASHBOARD_KPI_KEYS)
    } catch (err) {
      setPreferencesError(
        err instanceof ApiClientError ? err.message : "表示設定の取得に失敗しました",
      )
    } finally {
      setPreferencesLoading(false)
    }
  }, [hotelId])

  useEffect(() => {
    loadPreferences()
  }, [loadPreferences])

  const toggleDashboardKpiItem = (key: string, checked: boolean) => {
    setDashboardKpiItems((prev) => {
      if (checked) {
        if (prev.includes(key)) return prev
        // 定数の並び順を保つ
        return ALL_DASHBOARD_KPI_KEYS.filter((k) => k === key || prev.includes(k))
      }
      return prev.filter((k) => k !== key)
    })
  }

  /** 表示設定をサーバに保存し、その場でダッシュボードへ通知する（#51-2） */
  const handleSaveDisplaySettings = async () => {
    if (!hotelId || dashboardKpiItems.length === 0) return
    setSaving(true)
    try {
      await api.updatePreferences(hotelId, {
        showTopSitesSection,
        kpiItems: dashboardKpiItems,
      })
      window.dispatchEvent(new Event(PREFERENCES_UPDATED_EVENT))
      toast.success("表示設定を保存しました", {
        description: "ダッシュボードに反映されます（他の端末からも同じ表示になります）。",
      })
    } catch (err) {
      toast.error(err instanceof ApiClientError ? err.message : "表示設定の保存に失敗しました")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="workspace-page workspace-page-narrow">
      <PageHeading title="設定" description="ホテルの基本情報、料金・予算、データ連携、アカウントを管理します。" />
      <nav aria-label="設定内の移動" className="sticky top-0 z-20 grid grid-cols-3 gap-1 rounded-xl border bg-card p-1.5 shadow-sm sm:flex sm:flex-wrap">
        {[["hotel", "施設"], ["pricing", "料金・予算"], ["data", "データ取込"], ["competitors", "競合"], ["accounts", "アカウント"], ["appearance", "表示"]].map(([id, label]) => <Button key={id} variant="ghost" size="sm" className="h-10 justify-center sm:px-4" onClick={() => { const target = document.getElementById(`settings-${id}`); target?.scrollIntoView({ block: "start" }); target?.focus({ preventScroll: true }) }}>{label}</Button>)}
      </nav>
      <section id="settings-hotel" tabIndex={-1} aria-label="施設の設定" className="settings-group outline-none">
      <h2 className="settings-group-title">施設の基本情報</h2>

      <HotelSettingsCard />

      {/* 需要予測の準備状況（D-13）。設定タブではいつも出す */}
      <ForecastReadinessCard />

      {/* 初期設定の一括投入・既存ホテルからの複製・連携先の記録（#13） */}
      <HotelSetupToolsSection />

      {/* 連携キー（取得 PC が人のログインなしで送るための鍵。管理者・運営のみ — #141） */}
      {(user?.role === "ADMIN" || user?.role === "PLATFORM_ADMIN") && <IntegrationKeySection />}
      {/* 受信の記録（最後に届いた日時・PC からの報告。管理者・マネージャー・運営 — #141・#144） */}
      {canManage(user?.role) && <IntegrationRunsSection />}

      {/* ホテルの追加・削除（管理者・運営のみ — #81） */}
      {(user?.role === "ADMIN" || user?.role === "PLATFORM_ADMIN") && <HotelManagementSection />}

      <RoomTypeSection />
      <RoomClosureSection />
      <GroupBookingSection />
      <SalesChannelSection />
      {/* 休前日・休日の指定（ふだんは曜日と祝日から自動。自動で分からない日だけ日付ごとに直す） */}
      <DayClassSection />

      </section>
      <section id="settings-pricing" tabIndex={-1} aria-label="料金・予算" className="settings-group outline-none">
      <h2 className="settings-group-title">料金・予算</h2>
      <PriceRankSection />

      {/* 価格戦略の初期値（ヒアリング内容に応じて設定。2026-10 PDF b01 で料金設定画面から移した） */}
      <section aria-labelledby="strategy-initial-heading" className="space-y-3">
        <div>
          <h2 id="strategy-initial-heading" className="text-lg font-medium">価格戦略の初期値</h2>
          <p className="text-sm text-muted-foreground">
            ヒアリング内容に応じて設定する初期値です。日によって稼働と単価のどちらを優先するかは、日のタイプで AI が割り当て、
            予約の進み方で変えます（料金設定の日のAI分析で確認・シミュレーションできます）。
          </p>
        </div>
        <StrategyWeightsCard />
        <StrategyGuardrailsCard />
      </section>

      <BudgetSection />

      {/* 日別予算と CSV の取り込み（D-13） */}
      <DailyBudgetSection />

      {/* 日次実績の CSV 取り込み（PMS 連携までのつなぎ — #82） */}
      </section>
      <section id="settings-data" tabIndex={-1} aria-label="データの取り込み" className="settings-group outline-none">
      <h2 className="settings-group-title">データの取り込み</h2>
      <DailyDataImportSection />
      <DailyRoomDataImportSection />
      <OtaChannelDataImportSection />

      {/* 予約数（OTB）の取り込み（#24 E2） */}
      <OtbImportSection />

      {/* 過去の予約の推移（ブッキングカーブ）の一括取り込み（D-13）。予約明細から作る方法を先に置く（推奨） */}
      <ReservationImportSection />
      <BookingCurveImportSection />

      {/* 口コミ評価点の取り込み（F-ANA-04 / R-4-4） */}
      <ReviewScoresImportSection />

      </section>
      <section id="settings-competitors" tabIndex={-1} aria-label="競合ホテル" className="settings-group outline-none">
      <h2 className="settings-group-title">競合ホテル</h2>
      <CompetitorSection />

      {/* 競合価格の取得状況（取得元ごとの最後の取得・連続失敗 — #9 段階C） */}
      <CompetitorFetchStatusSection />

      {/* 競合価格の取り込み（#9 の段階A） */}
      <CompetitorPriceImportSection />

      {/* ユーザー管理（管理者 / マネージャー / 運営のみ。OPERATOR では何も描画されない — X-3） */}
      </section>
      <section id="settings-accounts" tabIndex={-1} aria-label="アカウント・セキュリティ" className="settings-group outline-none">
      <h2 className="settings-group-title">アカウント・セキュリティ</h2>
      <UserManagementSection />

      {/* 監査ログ（管理者・運営のみ — #89） */}
      {(user?.role === "ADMIN" || user?.role === "PLATFORM_ADMIN") && <AuditLogSection />}

      {/* IP 制限（テナントの管理者のみ — #12）。運営はテナント管理から解除だけを行う */}
      {user?.role === "ADMIN" && <IpRestrictionSection />}

      {/* パスワード変更・全端末ログアウト（全ロール — #89） */}
      <AccountSecurityCard />

      {/* テナントの作成・契約停止（運営のみ — #81） */}
      {user?.role === "PLATFORM_ADMIN" && <TenantManagementSection />}

      {/* トライアル（デモ）アカウントの管理（運営のみ） */}
      {user?.role === "PLATFORM_ADMIN" && <TrialManagementSection />}
      {user?.role === "PLATFORM_ADMIN" && process.env.NEXT_PUBLIC_DEMO_MODE === "true" && process.env.NEXT_PUBLIC_DEMO_ADMIN_CONSOLE === "true" && <OperatorAccountsSection />}

      </section>
      <section id="settings-appearance" tabIndex={-1} aria-label="表示設定" className="settings-group outline-none">
      <h2 className="settings-group-title">画面の表示</h2>
      {/* 外観（テーマ）— next-themes が localStorage に保存し、即座に反映される */}
      <Card>
        <CardHeader>
          <CardTitle>外観</CardTitle>
          <CardDescription>
            画面のテーマを切り替えます（この端末のブラウザにのみ保存されます）
          </CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center gap-3">
            <Label htmlFor="theme" className="whitespace-nowrap">
              テーマ
            </Label>
            <Select
              value={mounted ? (theme ?? "system") : "system"}
              onValueChange={setTheme}
              disabled={!mounted}
            >
              <SelectTrigger id="theme" className="w-56">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="light">ライト</SelectItem>
                <SelectItem value="dark">ダーク</SelectItem>
                <SelectItem value="system">システム設定に従う</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </CardContent>
      </Card>

      {/* ダッシュボード表示設定 */}
      <Card>
        <CardHeader>
          <CardTitle>ダッシュボード表示設定</CardTitle>
          <CardDescription>
            ダッシュボードに表示するセクションとKPI項目を選びます。利用者ごとに保存され、別の端末でも同じ表示になります。
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {preferencesError && (
            <ErrorCard message={preferencesError} onRetry={loadPreferences} />
          )}
          {preferencesLoading && (
            <p className="text-sm text-muted-foreground">表示設定を読み込んでいます...</p>
          )}
          <div className="flex items-center justify-between gap-4">
            <div className="space-y-0.5">
              <Label htmlFor="showTopSitesSection">「伸び率の高いサイト上位3件」を表示</Label>
              <p className="text-sm text-muted-foreground">
                ダッシュボードに、直近7日（または14日）に予約が伸びたサイトを予約明細から3件出します
              </p>
            </div>
            <Switch
              id="showTopSitesSection"
              checked={showTopSitesSection}
              onCheckedChange={setShowTopSitesSection}
            />
          </div>

          <Separator />

          <fieldset className="space-y-3">
            <legend className="text-sm font-medium leading-none">KPI進捗表に表示する指標</legend>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-4">
              {DASHBOARD_KPI_ITEMS.map((item) => (
                <div key={item.key} className="flex items-center gap-2">
                  <Checkbox
                    id={`dashboard-kpi-${item.key}`}
                    checked={dashboardKpiItems.includes(item.key)}
                    onCheckedChange={(checked) => toggleDashboardKpiItem(item.key, checked === true)}
                  />
                  <Label htmlFor={`dashboard-kpi-${item.key}`} className="font-normal">
                    {item.label}
                  </Label>
                </div>
              ))}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-4">
              <p className="text-sm text-muted-foreground">
                {dashboardKpiItems.length === 0
                  ? "1項目以上選択してください"
                  : `${dashboardKpiItems.length}項目を表示します`}
              </p>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => setDashboardKpiItems(ALL_DASHBOARD_KPI_KEYS)}
                  disabled={dashboardKpiItems.length === DASHBOARD_KPI_ITEMS.length}
                >
                  すべて選択
                </Button>
                <Button
                  size="sm"
                  className="gap-2"
                  onClick={handleSaveDisplaySettings}
                  disabled={dashboardKpiItems.length === 0 || !hotelId || saving || preferencesLoading}
                >
                  <Save className="h-4 w-4" aria-hidden />
                  {saving ? "保存中..." : "表示設定を保存"}
                </Button>
              </div>
            </div>
          </fieldset>
        </CardContent>
      </Card>
      </section>
    </div>
  )
}
