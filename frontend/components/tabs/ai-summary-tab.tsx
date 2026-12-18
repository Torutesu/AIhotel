"use client"

import { PageHeading } from "@/components/page-heading"

// 外部需要動向（メニュー名は 2026-10 に「AIまとめ」から変更）。
// 月別需要指数・外部要因の取得状況・要因カード（気候・インバウンド・アクセス）・週別の見通し・今後の注意事項は実データ
// （GET /external-signals/demand-index・/status・/factors — D-13）。AI総合予測コメントは日次バッチが Claude API で作る（AiComment の external-outlook）。
// イベントと周辺の新規ホテルは登録データ（GET /events・GET /new-hotels）を表示し、個別登録と規定フォーム（CSV）の取り込みができる。
// 要因のカードをクリックすると一覧が開き、CSV に書き出せる。

import { useRef, useState, type ReactNode } from "react"
import { Badge } from "@/components/ui/badge"
import { ExternalLink, Sun, Plane, Calendar, Building2, type LucideIcon } from "lucide-react"
import { useAuth } from "@/components/auth-provider"
import { useApiQuery } from "@/hooks/use-api-query"
import { FactorListDialog } from "@/components/external-demand/factor-list-dialog"
import { FactorCategoryCard } from "@/components/external-demand/factor-category-card"
import { WeeklyOutlookSection } from "@/components/external-demand/weekly-outlook-section"
import { UpcomingCautionsCard } from "@/components/external-demand/upcoming-cautions-card"
import { ErrorState } from "@/components/error-state"
import { AiOutlookCard } from "@/components/external-demand/ai-outlook-card"
import { EventsDialog, upcomingEvents } from "@/components/external-demand/events-dialog"
import { NewHotelsDialog } from "@/components/external-demand/new-hotels-dialog"
import { DemandIndexSection } from "@/components/external-demand/demand-index-section"
import { ExternalSignalsStatusCard } from "@/components/external-demand/external-signals-status-card"
import type { ExternalFactorRow } from "@/components/external-demand/factors"
import { formatEventRange, impactLabel } from "@/components/pricing/pricing-constants"
import { api, type ExternalFactors, type NewHotelOpening } from "@/lib/api"
import { startOfTodayJst, todayJstStr } from "@/lib/date"
import type { Event as HotelEvent } from "@shared/types"

/** 表示期間（例: 2026年10月〜2027年3月） */
function upcomingPeriodLabel(): string {
  const from = startOfTodayJst()
  from.setDate(1)
  const to = new Date(from)
  to.setMonth(to.getMonth() + 5)
  return `${from.getFullYear()}年${from.getMonth() + 1}月〜${to.getFullYear()}年${to.getMonth() + 1}月`
}

// 要因のカード。気候・インバウンド・アクセスは GET /external-signals/factors、イベント・新規ホテルは登録データ
const CATEGORIES: Array<{ key: string; name: string; icon: LucideIcon }> = [
  { key: "climate", name: "気候要因", icon: Sun },
  { key: "inbound", name: "インバウンド動向", icon: Plane },
  { key: "events", name: "イベント", icon: Calendar },
  { key: "access", name: "アクセス", icon: ExternalLink },
  { key: "hotels", name: "新規ホテル", icon: Building2 },
]
const SIGNAL_CATEGORIES = new Set(["climate", "inbound", "access"])

/** 登録データの要約（イベント・新規ホテルのカードの上部） */
function RegisteredSummary({
  title,
  loading,
  error,
  items,
  empty,
}: {
  title: string
  loading: boolean
  error: string | null
  items: Array<{ key: string; label: string; detail: string }>
  empty: string
}) {
  return (
    <div className="mb-3 space-y-1.5 rounded-md border border-primary/30 bg-primary/5 px-2.5 py-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-medium">{title}</span>
        <Badge variant="outline" className="text-[10px]">登録データ</Badge>
      </div>
      {loading ? (
        <p className="text-xs text-muted-foreground">読み込み中…</p>
      ) : error ? (
        <p className="text-xs text-negative">{error}</p>
      ) : items.length === 0 ? (
        <p className="text-xs text-muted-foreground">{empty}</p>
      ) : (
        <ul className="space-y-1">
          {items.map((item) => (
            <li key={item.key} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-xs">
              <span className="min-w-0 flex-1 basis-40 break-words font-medium">{item.label}</span>
              <span className="flex-shrink-0 tabular-nums text-muted-foreground">{item.detail}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function AISummaryTab() {
  const { hotelId } = useAuth()
  const categoryTrigger = useRef<HTMLElement | null>(null)
  const restoreCategoryFocus = (event: Event) => { event.preventDefault(); categoryTrigger.current?.focus() }
  const [openCategory, setOpenCategory] = useState<string | null>(null)
  const eventsQuery = useApiQuery<HotelEvent[]>(hotelId ? () => api.events(hotelId) : null, [hotelId], "イベントの取得に失敗しました")
  const hotelsQuery = useApiQuery<NewHotelOpening[]>(hotelId ? () => api.newHotels(hotelId) : null, [hotelId], "新規ホテルの取得に失敗しました")
  const factorsQuery = useApiQuery<ExternalFactors>(hotelId ? () => api.externalFactors(hotelId) : null, [hotelId], "外部要因の取得に失敗しました")
  const signalFactors = (key: string): ExternalFactorRow[] =>
    SIGNAL_CATEGORIES.has(key) ? (factorsQuery.data?.categories[key as "climate" | "inbound" | "access"] ?? []) : []
  const factorStatus: ReactNode = factorsQuery.loading ? (
    <p className="mb-3 text-xs text-muted-foreground">読み込み中…</p>
  ) : factorsQuery.error ? (
    <ErrorState message={factorsQuery.error} onRetry={factorsQuery.reload} className="mb-3" />
  ) : null

  const upcoming = upcomingEvents(eventsQuery.data ?? [])
  const today = todayJstStr()
  const upcomingHotels = (hotelsQuery.data ?? []).filter((h) => h.openingDate.slice(0, 10) >= today)
  const registered: Record<string, ReactNode> = {
    events: (
      <RegisteredSummary
        title={`今後のイベント ${upcoming.length}件`}
        loading={eventsQuery.loading}
        error={eventsQuery.error}
        empty="登録されたイベントはありません。クリックして登録・取り込みできます。"
        items={upcoming.slice(0, 3).map((e) => ({
          key: e.id,
          label: e.name,
          detail: `${formatEventRange(e.startDate, e.endDate)}${e.expectedImpact ? `・${impactLabel(e.expectedImpact).replace("影響度:", "影響")}` : ""}`,
        }))}
      />
    ),
    hotels: (
      <RegisteredSummary
        title={`開業予定 ${upcomingHotels.length}軒・計 ${upcomingHotels.reduce((sum, h) => sum + (h.rooms ?? 0), 0).toLocaleString()}室`}
        loading={hotelsQuery.loading}
        error={hotelsQuery.error}
        empty="登録された新規ホテルはありません。クリックして登録・取り込みできます。"
        items={upcomingHotels.slice(0, 3).map((h) => ({
          key: h.id,
          label: h.name,
          detail: `${h.openingDate.slice(5, 10).replace("-", "/")}開業${h.rooms != null ? `・${h.rooms}室` : ""}`,
        }))}
      />
    ),
  }
  const openedCategory = CATEGORIES.find((c) => c.key === openCategory && SIGNAL_CATEGORIES.has(c.key)) ?? null

  return (
    <div className="workspace-page">
      <PageHeading title="外部需要動向" description={`外部要因に基づく当月から6ヶ月（${upcomingPeriodLabel()}）のマーケット動向予測`} />

      {/* AI総合予測コメント（日次バッチが Claude API で作る — D-13） */}
      <AiOutlookCard hotelId={hotelId} />

      {/* 月別需要指数（実データ — D-13）と外部要因の取得状況 */}
      <DemandIndexSection />
      <ExternalSignalsStatusCard />

      {/* 週別の見通し（実データ — D-13） */}
      <WeeklyOutlookSection data={factorsQuery.data} loading={factorsQuery.loading} error={factorsQuery.error} onRetry={factorsQuery.reload} />

      {/* 外部要因カテゴリ別詳細（時間軸b: 要因による期間）。カードをクリックすると一覧・CSV出力（2026-10） */}
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,20rem),1fr))] gap-4">
        {CATEGORIES.map((category) => (
          <FactorCategoryCard
            key={category.key}
            name={category.name}
            icon={category.icon}
            factors={signalFactors(category.key)}
            linkLabel={SIGNAL_CATEGORIES.has(category.key) ? "一覧・CSV出力" : "一覧・登録・CSV"}
            onOpen={(trigger) => { categoryTrigger.current = trigger; setOpenCategory(category.key) }}
            top={SIGNAL_CATEGORIES.has(category.key) ? factorStatus : registered[category.key]}
            emptyText={
              SIGNAL_CATEGORIES.has(category.key) && !factorsQuery.loading && !factorsQuery.error
                ? "この区分の情報はまだありません。取得状況は「外部要因の取得状況」で確認できます。"
                : undefined
            }
          />
        ))}
      </div>

      <EventsDialog
        open={openCategory === "events"}
        onOpenChange={(open) => !open && setOpenCategory(null)}
        onCloseAutoFocus={restoreCategoryFocus}
        events={eventsQuery.data}
        loading={eventsQuery.loading}
        error={eventsQuery.error}
        onReload={eventsQuery.reload}
      />
      <NewHotelsDialog
        open={openCategory === "hotels"}
        onOpenChange={(open) => !open && setOpenCategory(null)}
        onCloseAutoFocus={restoreCategoryFocus}
        hotels={hotelsQuery.data}
        loading={hotelsQuery.loading}
        error={hotelsQuery.error}
        onReload={hotelsQuery.reload}
      />
      <FactorListDialog
        open={openedCategory != null}
        onOpenChange={(open) => !open && setOpenCategory(null)}
        onCloseAutoFocus={restoreCategoryFocus}
        category={openedCategory?.name ?? ""}
        factors={openedCategory ? signalFactors(openedCategory.key) : []}
        attribution={factorsQuery.data?.weatherAttribution}
      />

      {/* 今後の注意事項（実データ — D-13） */}
      <UpcomingCautionsCard factors={factorsQuery.data} events={upcoming} hotels={hotelsQuery.data ?? []} today={today} />
    </div>
  )
}
