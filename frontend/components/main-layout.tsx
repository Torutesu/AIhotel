"use client"

import { useEffect, useRef, useState } from "react"
import { useRouter } from "next/navigation"
import {
  LayoutDashboard,
  TrendingUp,
  BarChart3,
  FileText,
  MessageCircle,
  Settings,
  Globe,
  LogOut,
  Loader2,
  Menu,
  X,
  PanelLeftClose,
  PanelLeftOpen,
  AlertCircle,
} from "lucide-react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import { DashboardTab } from "@/components/tabs/dashboard-tab"
import { PricingTab } from "@/components/tabs/pricing-tab"
import { AnalysisTab } from "@/components/tabs/analysis-tab"
import { ReportsTab } from "@/components/tabs/reports-tab"
import { SettingsTab } from "@/components/tabs/settings-tab"
import { AISummaryTab } from "@/components/tabs/ai-summary-tab"
import { ChatInterface } from "@/components/chat-interface"
import { DemoModeBanner } from "@/components/demo-mode-banner"
import { TrialBanner } from "@/components/trial-banner"
import { useAuth } from "@/components/auth-provider"
import { useAppState } from "@/components/app-state-provider"
import { LoginForm } from "@/components/login-form"
import { ErrorBoundary } from "@/components/error-boundary"
import { NoHotelState } from "@/components/onboarding/no-hotel-state"
import { ForcePasswordChange } from "@/components/onboarding/force-password-change"
import { ConfirmDialog } from "@/components/confirm-dialog"
import { HotelSwitcher } from "@/components/hotel-switcher"
import type { Tab } from "@shared/types"
import type { AlertLinkTarget } from "@/lib/alert-link"
import { BrandLockup } from "@/components/brand-lockup"
import { APP_NAME } from "@/lib/brand"
import { parseDateStr } from "@/lib/date"
import { trackUsage } from "@/lib/api/usage"

const tabs = [
  { id: "dashboard" as const, label: "ダッシュボード", icon: LayoutDashboard },
  { id: "pricing" as const, label: "ダイナミックプライシング", icon: TrendingUp },
  { id: "analysis" as const, label: "分析", icon: BarChart3 },
  { id: "reports" as const, label: "レポート", icon: FileText },
  { id: "ai-summary" as const, label: "外部需要動向", icon: Globe },
]

const SIDEBAR_COLLAPSED_KEY = "hrms.sidebarCollapsed"

/** タブごとのブラウザタブ表示名（F-8） */
const TAB_TITLES: Record<Tab, string> = {
  dashboard: "ダッシュボード",
  pricing: "ダイナミックプライシング",
  analysis: "分析",
  reports: "レポート",
  "ai-summary": "外部需要動向",
  settings: "設定",
}

export function MainLayout() {
  // タブ・対象年月・分析ビューは URL（?tab=&year=&month=&view=）が唯一の出所（U-8）
  const { tab: activeTab, setTab, navigate, setPeriodMonth, year, month, hotelParam } = useAppState()
  const [chatOpen, setChatOpen] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [mobileNavOpen, setMobileNavOpen] = useState(false)
  const chatButtonRef = useRef<HTMLButtonElement>(null)
  const mobileChatButtonRef = useRef<HTMLButtonElement>(null)
  const mobileMenuRef = useRef<HTMLButtonElement>(null)
  // 分析タブの日付からダイナミックプライシングへ遷移する際の対象日
  const [pricingFocusDate, setPricingFocusDate] = useState<Date | null>(null)
  // ログアウト確認ダイアログ（F-5）
  const [logoutConfirmOpen, setLogoutConfirmOpen] = useState(false)
  const { user, loading, logout, restoreError, retryRestore, canSwitchHotel, hotels, hotelId } = useAuth()
  const router = useRouter()
  const operationsUser = (user?.operationsAccess || user?.role === "PLATFORM_ADMIN") && process.env.NEXT_PUBLIC_DEMO_ADMIN_CONSOLE === "true"

  useEffect(() => {
    if (operationsUser) router.replace("/operations")
  }, [operationsUser, router])

  const usageView = useRef("")
  useEffect(() => {
    const key = `${user?.id}:${hotelId}:${activeTab}`
    if (user && user.role !== "PLATFORM_ADMIN" && hotelId && usageView.current !== key) {
      usageView.current = key
      void trackUsage(`view_${activeTab}`, hotelId)
    }
  }, [activeTab, user, hotelId])

  // 表示中のタブをブラウザのタブ名に反映する（F-8）
  useEffect(() => {
    document.title = user ? `${TAB_TITLES[activeTab]} | ${APP_NAME}` : APP_NAME
  }, [activeTab, user])

  // 折りたたみ状態を記憶する（デスクトップのみ意味を持つ）
  useEffect(() => {
    if (typeof window === "undefined") return
    setCollapsed(window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "true")
  }, [])

  const toggleCollapsed = () => {
    setCollapsed((prev) => {
      const next = !prev
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next))
      return next
    })
  }

  const selectTab = (tab: Tab) => {
    setTab(tab)
    setMobileNavOpen(false)
  }

  // アラートの linkTab は Tab と 1:1 ではないため変換表で解決する（F-4）。
  // 対象日・対象月の年月で開き、料金設定ではその日を強調する（先々のアラートを今月で開かない — 2026-10-23 a01）
  const handleAlertNavigate = (target: AlertLinkTarget) => {
    if (target.focusDate) setPricingFocusDate(parseDateStr(target.focusDate))
    navigate({ tab: target.tab, analysisView: target.analysisView, periodMonth: target.periodMonth })
    setMobileNavOpen(false)
  }

  // 画面幅を戻したとき、モバイル用のフォーカストラップを残さない。
  useEffect(() => {
    const desktop = window.matchMedia("(min-width: 768px)")
    const closeOnDesktop = () => { if (desktop.matches) setMobileNavOpen(false) }
    desktop.addEventListener("change", closeOnDesktop)
    return () => desktop.removeEventListener("change", closeOnDesktop)
  }, [])

  if (loading) {
    return (
      <div className="flex h-screen items-center justify-center bg-background">
        <div role="status" className="flex flex-col items-center gap-3 text-sm text-muted-foreground"><Loader2 className="h-6 w-6 animate-spin" aria-hidden /><span>画面を読み込んでいます</span></div>
      </div>
    )
  }

  // セッション確認が「未ログイン」以外の理由（429/503/ネットワーク断など）で失敗した場合は
  // トークンを保持したまま再試行を促す（F-2）
  if (!user && restoreError) {
    return (
      <div className="flex h-screen flex-col items-center justify-center gap-4 bg-background px-6 text-center">
        <AlertCircle className="h-8 w-8 text-destructive" aria-hidden />
        <div className="space-y-1">
          <p className="text-sm font-medium text-foreground">セッションを確認できませんでした</p>
          <p className="text-sm text-muted-foreground">{restoreError}</p>
        </div>
        <Button onClick={retryRestore}>再試行</Button>
      </div>
    )
  }

  if (!user) {
    return <LoginForm />
  }

  if (operationsUser) return null

  // 一時パスワードでログインした直後は、パスワードを変えるまで他の画面を使えない（#89）
  if (user.mustChangePassword) {
    return <ForcePasswordChange />
  }

  // アクセスできるホテルが無いと、どのタブも表示するものが無い。初期設定の画面を出す（#81）
  if (hotels.length === 0) {
    return <NoHotelState />
  }

  // ホテルを切り替えたら、前ホテルで開いていたフォームや確認中の内容を残さない。
  // API取得は useApiQuery がホテルごとにやり直すが、ローカル状態までは消えないため、
  // 本文はホテル単位でも作り直す。
  const contentHotelId =
    hotels.find((h) => h.id === hotelParam)?.id ??
    hotels.find((h) => h.id === user.hotelId)?.id ??
    hotels[0]?.id ??
    null
  const contentKey = `${activeTab}:${contentHotelId ?? "none"}`

  const sidebarContent = <>
        <div
          className={cn(
            "flex items-center border-b border-sidebar-border py-6",
            collapsed ? "justify-between px-5 md:flex-col md:gap-3 md:px-3" : "justify-between px-5",
          )}
        >
          <BrandLockup className={cn(collapsed && "md:hidden")} />
          {collapsed && <BrandLockup compact className="hidden md:inline-flex" />}

          {/* デスクトップ: 折りたたみ切り替え */}
          <Button
            variant="ghost"
            size="icon"
            className="hidden h-8 w-8 flex-shrink-0 text-sidebar-foreground hover:bg-sidebar-accent md:inline-flex"
            onClick={toggleCollapsed}
            title={collapsed ? "サイドバーを開く" : "サイドバーを折りたたむ"}
            aria-label={collapsed ? "サイドバーを開く" : "サイドバーを折りたたむ"}
          >
            {collapsed ? (
              <PanelLeftOpen className="h-4 w-4" aria-hidden />
            ) : (
              <PanelLeftClose className="h-4 w-4" aria-hidden />
            )}
          </Button>

          {/* モバイル: 閉じるボタン */}
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11 flex-shrink-0 text-sidebar-foreground hover:bg-sidebar-accent md:hidden"
            onClick={() => setMobileNavOpen(false)}
            title="メニューを閉じる"
            aria-label="メニューを閉じる"
          >
            <X className="h-4 w-4" aria-hidden />
          </Button>
        </div>

        {/* ホテル切替（複数ホテルにアクセスできるユーザーのみ表示 — X-5） */}
        {canSwitchHotel && (
          <div className={cn("border-b border-sidebar-border px-4 py-3", collapsed && "md:px-2")}>
            <HotelSwitcher compact={collapsed} className={cn(collapsed && "md:flex-col md:gap-1")} />
          </div>
        )}

        <nav aria-label="メインメニュー" className="flex-1 space-y-1 overflow-y-auto px-3 py-5">
          <p className={cn("mb-3 px-3 text-[10px] font-semibold tracking-widest text-muted-foreground", collapsed && "md:hidden")}>ワークスペース</p>
          {tabs.map((tab) => {
            const Icon = tab.icon
            const isActive = activeTab === tab.id

            return (
              <button
                key={tab.id}
                onClick={() => selectTab(tab.id)}
                title={collapsed ? tab.label : undefined}
                aria-label={tab.label}
                aria-current={isActive ? "page" : undefined}
                className={cn(
                  "flex w-full items-center gap-3 whitespace-nowrap rounded-lg px-3 py-3 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar",
                  collapsed && "md:justify-center md:px-0",
                  isActive
                    ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-xs"
                    : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
                )}
              >
                <Icon className="h-[18px] w-[18px] flex-shrink-0" aria-hidden />
                <span className={cn(collapsed && "md:hidden")}>{tab.label}</span>
              </button>
            )
          })}
        </nav>

        <div className="shrink-0 space-y-3 border-t border-sidebar-border p-3">
          <button
            onClick={() => selectTab("settings")}
            title={collapsed ? "設定" : undefined}
            aria-label="設定"
            aria-current={activeTab === "settings" ? "page" : undefined}
            className={cn(
              "flex w-full items-center gap-3 rounded-lg px-3 py-3 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:ring-offset-2 focus-visible:ring-offset-sidebar",
              collapsed && "md:justify-center md:px-0",
              activeTab === "settings"
                ? "bg-sidebar-primary text-sidebar-primary-foreground shadow-xs"
                : "text-sidebar-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
            )}
          >
            <Settings className="h-[18px] w-[18px] flex-shrink-0" aria-hidden />
            <span className={cn(collapsed && "md:hidden")}>設定</span>
          </button>

          <div
            className={cn(
              "flex items-center gap-3 rounded-lg border border-sidebar-border bg-sidebar-accent/40 px-3 py-3",
              collapsed ? "md:justify-center" : "justify-between",
            )}
          >
            <div className={cn("min-w-0", collapsed && "md:hidden")}>
              <p className="truncate text-sm font-medium text-sidebar-foreground">{user.name}</p>
              {user.role !== "PLATFORM_ADMIN" && <p className="truncate text-xs text-muted-foreground">{user.email}</p>}
            </div>
            <Button
              variant="ghost"
              size="icon"
              className="h-8 w-8 flex-shrink-0 text-sidebar-foreground hover:bg-sidebar-accent"
              onClick={() => setLogoutConfirmOpen(true)}
              title="ログアウト"
              aria-label="ログアウト"
            >
              <LogOut className="h-4 w-4" aria-hidden />
            </Button>
          </div>

          <div className={cn("px-3 pb-1 text-[10px] text-muted-foreground", collapsed && "md:hidden")}>
            <p>© 2026 {APP_NAME}</p>
          </div>
        </div>
  </>

  return (
    <div className="fixed inset-0 flex overflow-hidden bg-background">
      <a href="#main-content" className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[150] focus:rounded-lg focus:bg-primary focus:px-4 focus:py-3 focus:text-primary-foreground">本文へ移動</a>
      <aside className={cn("hidden min-h-0 shrink-0 flex-col border-r border-sidebar-border bg-sidebar md:flex", collapsed ? "w-[72px]" : "w-66")}>
        {sidebarContent}
      </aside>
      <DialogPrimitive.Root open={mobileNavOpen} onOpenChange={setMobileNavOpen}>
        <DialogPrimitive.Portal>
          <DialogPrimitive.Overlay className="fixed inset-0 z-40 bg-black/40" />
          <DialogPrimitive.Content
            aria-describedby={undefined}
            className="fixed inset-y-0 left-0 z-50 flex w-72 max-w-[calc(100%-2rem)] flex-col border-r border-sidebar-border bg-sidebar outline-none"
            onCloseAutoFocus={(event) => { event.preventDefault(); mobileMenuRef.current?.focus() }}
          >
            <DialogPrimitive.Title className="sr-only">メニュー</DialogPrimitive.Title>
            {sidebarContent}
          </DialogPrimitive.Content>
        </DialogPrimitive.Portal>
      </DialogPrimitive.Root>


      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* モバイル用トップバー */}
        <div className="flex min-h-16 shrink-0 flex-wrap items-center gap-x-3 border-b border-sidebar-border bg-sidebar px-3 py-2 md:hidden">
          <Button
            variant="ghost"
            size="icon"
            className="h-11 w-11 flex-shrink-0"
            ref={mobileMenuRef}
            aria-expanded={mobileNavOpen}
            aria-haspopup="dialog"
            onClick={() => setMobileNavOpen(true)}
            title="メニューを開く"
            aria-label="メニューを開く"
          >
            <Menu className="h-5 w-5" aria-hidden />
          </Button>
          <BrandLockup size="small" />
          <Button
            ref={mobileChatButtonRef}
            variant="ghost"
            size="icon"
            className="ml-auto h-11 w-11 flex-shrink-0"
            onClick={() => setChatOpen(true)}
            title="AIアシスタントを開く"
            aria-label="AIアシスタントを開く"
            aria-expanded={chatOpen}
            aria-haspopup="dialog"
          >
            <MessageCircle className="h-5 w-5" aria-hidden />
          </Button>
          {/* ホテル切替（複数ホテルにアクセスできるユーザーのみ表示 — X-5） */}
          <HotelSwitcher compact className="w-full min-w-0 pb-3" />
        </div>

        {restoreError && <div role="alert" className="flex flex-wrap items-center justify-center gap-2 border-b bg-muted px-4 py-2 text-sm"><span>認証状態を確認できません：{restoreError}</span><Button size="sm" variant="outline" onClick={retryRestore}>再試行</Button></div>}
        {!user.trial?.expiresAt && <DemoModeBanner />}
        <TrialBanner />

        {/* Main Content Area */}
        <main key={contentKey} id="main-content" tabIndex={-1} aria-label={TAB_TITLES[activeTab]} className="relative min-h-0 flex-1 overflow-auto overscroll-contain pb-20 outline-none md:pb-24">
          {/* key でタブ・ホテルを切り替えたら境界の状態も戻す（#91） */}
          <ErrorBoundary key={contentKey}>
            {activeTab === "dashboard" && <DashboardTab onAlertNavigate={handleAlertNavigate} />}
            {activeTab === "pricing" && (
              <PricingTab focusDate={pricingFocusDate} onFocusDateHandled={() => setPricingFocusDate(null)} />
            )}
            {activeTab === "analysis" && (
              <AnalysisTab
                onNavigateToPricing={(date) => {
                  setPricingFocusDate(date)
                  setPeriodMonth(
                    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`,
                  )
                  selectTab("pricing")
                }}
              />
            )}
            {activeTab === "reports" && <ReportsTab />}
            {activeTab === "ai-summary" && <AISummaryTab />}
            {activeTab === "settings" && <SettingsTab />}
          </ErrorBoundary>
        </main>
      </div>

      {/* Chat Button - Bottom Right */}
      <Button
        size="icon"
        className="fixed bottom-5 right-5 z-30 hidden h-12 w-12 rounded-2xl border border-primary/10 shadow-lg md:inline-flex md:bottom-6 md:right-6"
        ref={chatButtonRef}
        onClick={() => setChatOpen(!chatOpen)}
        aria-label={chatOpen ? "AIアシスタントを閉じる" : "AIアシスタントを開く"}
        aria-expanded={chatOpen}
        aria-haspopup="dialog"
      >
        <MessageCircle className="h-6 w-6" aria-hidden />
      </Button>

      {/* Chat Interface */}
      <ChatInterface
        triggerRef={chatButtonRef}
        onRestoreFocus={() => (window.matchMedia("(min-width: 768px)").matches ? chatButtonRef : mobileChatButtonRef).current?.focus()}
        isOpen={chatOpen}
        onClose={() => setChatOpen(false)}
        context={{ tab: TAB_TITLES[activeTab], year, month }}
      />

      {/* ログアウトの確認（F-5） */}
      <ConfirmDialog
        open={logoutConfirmOpen}
        onOpenChange={setLogoutConfirmOpen}
        title="ログアウトしますか？"
        description="保存していない入力内容は失われます。"
        confirmLabel="ログアウト"
        onConfirm={() => {
          setLogoutConfirmOpen(false)
          void logout()
        }}
      />
    </div>
  )
}
