"use client"

import { PageHeading } from "@/components/page-heading"

// ダイナミックプライシングタブ（U-15 で各セクションを components/pricing/* へ分割したコンテナ）
//
// 実データ: GET /pricing/calendar・GET/PUT /pricing/strategy・GET /pricing/simulation・
//           POST /pricing/recompute・GET /events（登録・取り込みは外部需要動向 — 2026-10）
// AI価格最適化の提案は日次バッチが Claude API で作る（D-13。ANTHROPIC_API_KEY が無いときは出さない）。
// 現在ランク（SC）はTL料金画面の取得値。販売価格の履歴（HR）は別途取得が必要。

import { useCallback, useEffect, useMemo, useState } from "react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { ErrorCard } from "@/components/error-state"
import { LabeledMonthPicker } from "@/components/month-picker"
import { useAppState, usePeriod } from "@/components/app-state-provider"
import { useAuth } from "@/components/auth-provider"
import { useJstDate } from "@/hooks/use-jst-date"
import { useApiQuery } from "@/hooks/use-api-query"

import { LandingForecastSummary } from "@/components/pricing/landing-forecast-summary"
import { ALL_ROOM_TYPES, PriceCalendarSection } from "@/components/pricing/price-calendar-section"
import { EventListCard } from "@/components/pricing/event-list-card"
import { DayAnalysisDialog } from "@/components/pricing/day-analysis-dialog"
import {
  type MonthCalendar,
} from "@/components/pricing/pricing-constants"

import { api, type PricingCalendarDay, type RoomType } from "@/lib/api"
import { RankReviewSection } from "@/components/pricing/rank-review-section"
import { AiPricingProposals } from "@/components/pricing/ai-pricing-proposals"
import type { Event as HotelEvent } from "@shared/types"
import { monthRange, toDateStr } from "@/lib/date"
import { average } from "@/lib/format"
import { kpiRatio, roundRate, roundYen } from "@shared/pricing"

interface PricingTabProps {
  /** 日別分析から遷移してきた際に開く対象日 */
  focusDate?: Date | null
  /** 対象日への遷移処理が完了したことを親に伝える */
  onFocusDateHandled?: () => void
}

export function PricingTab({ focusDate, onFocusDateHandled }: PricingTabProps = {}) {
  const [pricingView, setPricingView] = useState("calendar")
  const { hotelId, hotel } = useAuth()
  const { setTab } = useAppState()
  // 対象年月は全タブ共有（URL の ?year=&month= と同期 — U-8）
  const { year: selectedYear, month: selectedMonth, periodMonth, setPeriodMonth } = usePeriod()

  const currentMonth = useJstDate().slice(0, 7)
  useEffect(() => {
    if (pricingView === "review" && periodMonth < currentMonth) setPeriodMonth(currentMonth)
  }, [pricingView, periodMonth, currentMonth, setPeriodMonth])

  // 日別分析から遷移してきた日（該当行をハイライトする）
  const [highlightedDate, setHighlightedDate] = useState<string | null>(
    focusDate ? toDateStr(focusDate) : null,
  )

  const [selectedRowForAnalysis, setSelectedRowForAnalysis] = useState<PricingCalendarDay | null>(
    null,
  )

  // 日別価格カレンダーのタイプ切り替え（ALL ＋ 各部屋タイプ — 2026-10-24）。ホテルを変えたら ALL に戻す
  const [calendarRoomType, setCalendarRoomType] = useState(ALL_ROOM_TYPES)
  const [roomTypeHotel, setRoomTypeHotel] = useState(hotelId)
  if (roomTypeHotel !== hotelId) {
    setSelectedRowForAnalysis(null)
    setRoomTypeHotel(hotelId)
    setCalendarRoomType(ALL_ROOM_TYPES)
  }


  // 日別分析から日付付きで遷移してきたら該当行をハイライトする（対象月の切り替えは呼び出し側が行う）
  useEffect(() => {
    if (!focusDate) return
    setHighlightedDate(toDateStr(focusDate))
    onFocusDateHandled?.()
  }, [focusDate, onFocusDateHandled])

  const range = useMemo(() => monthRange(selectedYear, selectedMonth), [selectedYear, selectedMonth])

  // ホテル・年月を切り替えた直後に前の条件のレスポンスが遅れて返っても使わない（#91）
  const {
    data: calendarData,
    loading,
    error,
    reload: loadData,
  } = useApiQuery<MonthCalendar>(
    hotelId
      ? async () => {
          const calendar = await api.pricingCalendar(hotelId, selectedYear, selectedMonth)
          return { year: calendar.year, month: calendar.month, totalRooms: calendar.totalRooms, maxRank: calendar.maxRank, calendar: calendar.calendar }
        }
      : null,
    [hotelId, selectedYear, selectedMonth],
    "データの取得に失敗しました",
  )
  const monthsData = useMemo(() => (calendarData ? [calendarData] : []), [calendarData])

  // タイプ切り替えの選択肢。取れなくても ALL だけで表は使える
  const { data: roomTypesData } = useApiQuery<RoomType[]>(
    hotelId ? () => api.roomTypes(hotelId) : null,
    [hotelId],
    "部屋タイプの取得に失敗しました",
  )
  const roomTypeOptions = useMemo(
    () => (roomTypesData ?? []).filter((t) => t.isActive).map((t) => ({ id: t.id, name: t.name })),
    [roomTypesData],
  )
  // 選んでいたタイプが一覧から消えたら（無効にされた・再読込で無くなった）ALL に戻す。黙って ALL の数値を出さない
  if (
    roomTypesData &&
    calendarRoomType !== ALL_ROOM_TYPES &&
    !roomTypeOptions.some((t) => t.id === calendarRoomType)
  ) {
    setCalendarRoomType(ALL_ROOM_TYPES)
  }
  // 選んだタイプの数値（ALL のときは取らない。着地予測・オンハンド状況は ALL のまま）
  const {
    data: typeCalendarData,
    loading: typeCalendarLoading,
    error: typeCalendarError,
    reload: reloadTypeCalendar,
  } = useApiQuery<MonthCalendar & { roomTypeId: string }>(
    hotelId && calendarRoomType !== ALL_ROOM_TYPES
      ? async () => {
          const calendar = await api.pricingCalendar(hotelId, selectedYear, selectedMonth, calendarRoomType)
          return {
            roomTypeId: calendarRoomType,
            year: calendar.year,
            month: calendar.month,
            totalRooms: calendar.totalRooms,
            maxRank: calendar.maxRank,
            calendar: calendar.calendar,
          }
        }
      : null,
    [hotelId, selectedYear, selectedMonth, calendarRoomType],
    "タイプ別の数値の取得に失敗しました",
  )

  const refreshCalendar = useCallback(() => {
    if (!hotelId || loading || typeCalendarLoading) return
    void loadData()
    if (calendarRoomType !== ALL_ROOM_TYPES) void reloadTypeCalendar()
  }, [hotelId, loading, typeCalendarLoading, loadData, calendarRoomType, reloadTypeCalendar])

  // PCからの受信は別セッションで起きる。非表示中や分析ダイアログの操作中は再取得しない。
  useEffect(() => {
    if (pricingView !== "calendar" || selectedRowForAnalysis || !hotelId) return
    const refreshVisible = () => {
      if (document.visibilityState === "visible") refreshCalendar()
    }
    const timer = window.setInterval(refreshVisible, 60_000)
    document.addEventListener("visibilitychange", refreshVisible)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener("visibilitychange", refreshVisible)
    }
  }, [pricingView, selectedRowForAnalysis, hotelId, refreshCalendar])

  // 当月の登録済みイベント。一覧カード・カレンダー・日別詳細で同じデータを使う（#80）
  const {
    data: eventsData,
    loading: eventsLoading,
    error: eventsError,
    reload: loadEvents,
  } = useApiQuery<HotelEvent[]>(
    hotelId ? () => api.events(hotelId, range.startDate, range.endDate) : null,
    [hotelId, range.startDate, range.endDate],
    "イベント情報の取得に失敗しました",
  )
  const events = useMemo(() => eventsData ?? [], [eventsData])

  // 現在値（実績が確定した日のみを集計した実データ）。
  // 着地予測は GET /pricing/simulation（LandingForecastSummary）が担当し、ここでは算出しない（U-2）。
  const currentPerformance = useMemo(() => {
    const actualDays = monthsData
      .flatMap((m) => m.calendar)
      .filter((d) => d.actualOccupancy != null || d.actualAdr != null)
    // 表示ルール（はいむるぶし導入計画 P1-10）: 日の値を平均せず合計の比で出す。
    // ADR = 売上 ÷ 販売室数、稼働率 = 販売室数 ÷ 販売可能室数、RevPAR = 売上 ÷ 販売可能室数（OCC×ADR にしない）
    let revenue = 0
    let revenueRooms = 0
    let soldRooms = 0
    let sellableRooms = 0
    for (const d of actualDays) {
      if (d.onHandRooms == null) continue
      const sellable = d.availableRooms
      if (sellable != null) {
        soldRooms += d.onHandRooms
        sellableRooms += sellable
      }
      if (d.currentRevenue != null) {
        revenue += d.currentRevenue
        revenueRooms += d.currentRevenueRooms ?? d.onHandRooms
      }
    }
    // 販売可能室数を返さない API（デモ）のときは従来どおり日の値から
    if (sellableRooms === 0 && revenueRooms === 0) {
      return {
        adr: average(actualDays.map((d) => d.actualAdr)),
        occupancy: average(actualDays.map((d) => d.actualOccupancy)),
        revPar: null,
      }
    }
    const revenueSellable = actualDays.reduce(
      (sum, d) => (d.onHandRooms != null && d.currentRevenue != null && d.availableRooms != null ? sum + d.availableRooms : sum),
      0,
    )
    return {
      adr: roundYen(kpiRatio(revenue, revenueRooms)),
      occupancy: roundRate(kpiRatio(soldRooms, sellableRooms)),
      revPar: roundYen(kpiRatio(revenue, revenueSellable)),
    }
  }, [monthsData])

  if (!hotelId) {
    return (
      <div className="p-4">
        <p className="text-sm text-muted-foreground">ホテル情報を読み込んでいます...</p>
      </div>
    )
  }

  if (error) {
    return (
      <div className="p-4">
        <ErrorCard message={error} onRetry={loadData} />
      </div>
    )
  }

  return (
    <div className="workspace-page workspace-page-wide">
      <PageHeading title="ダイナミックプライシング" description="需要予測と予約の進み方をもとに、日ごとの価格を確認・調整します。" />

      {/* AI価格最適化の提案（日次バッチが Claude API で作る — D-13） */}
      <AiPricingProposals hotelId={hotelId} />

      {/* 価格戦略の重み付け・推奨の調整・価格の幅・固定期間は、ヒアリングで決める初期値として設定画面へ移した（2026-10 PDF b01） */}
      <p className="rounded-lg border border-dashed px-4 py-3 text-xs leading-relaxed text-muted-foreground">
        価格戦略の重み付け・推奨の調整（価格の幅・推奨を固定する期間）は、ヒアリング内容に応じた初期値として
        <Button variant="link" className="h-auto px-1 py-0 text-xs" onClick={() => setTab("settings")}>
          設定画面の「価格戦略の初期値」
        </Button>
        で設定します。日のタイプは実績と予約の傾向から推定します。日別の詳細では推奨の根拠と試算を確認できます。
      </p>

      <Card>
        <CardContent className="px-3 py-2.5">
          {/* フィルターコントロール（表示は1か月のみ・表示月を選択） */}
          <div className="mb-2.5 flex flex-wrap items-center gap-3">
            <LabeledMonthPicker
              id="pricing-period"
              label="表示月"
              value={periodMonth}
              minMonth={pricingView === "review" ? currentMonth : undefined}
              onChange={setPeriodMonth}
            />

          </div>

          <div className="flex gap-4 border-b mb-4" role="tablist" aria-label="料金の検討方法">
            {[['calendar','ランク設定・日別状況'],['review','ランク変更案']].map(([value,label]) => <button key={value} role="tab" id={`pricing-tab-${value}`} aria-controls={`pricing-panel-${value}`} tabIndex={pricingView === value ? 0 : -1} onKeyDown={(event) => {
              if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return
              event.preventDefault()
              const next = event.key === "Home" ? "calendar" : event.key === "End" ? "review" : value === "calendar" ? "review" : "calendar"
              setPricingView(next)
              document.getElementById(`pricing-tab-${next}`)?.focus()
            }} aria-selected={pricingView === value} className={`min-h-11 px-2 text-sm border-b-2 ${pricingView === value ? 'border-foreground font-semibold' : 'border-transparent text-muted-foreground'}`} onClick={() => setPricingView(value)}>{label}</button>)}
          </div>
          <div role="tabpanel" id="pricing-panel-review" aria-labelledby="pricing-tab-review" hidden={pricingView !== "review"}><RankReviewSection key={`${hotelId}-${selectedYear}-${selectedMonth}`} hotelId={hotelId} year={selectedYear} month={selectedMonth} days={calendarData?.year === selectedYear && calendarData.month === selectedMonth ? calendarData.calendar : []} /></div>
          <div role="tabpanel" id="pricing-panel-calendar" aria-labelledby="pricing-tab-calendar" hidden={pricingView !== "calendar"}>
          {/* 着地予測（U-2 — GET /pricing/simulation / POST /pricing/recompute） */}
          <LandingForecastSummary
            showRecompute={false}
            year={selectedYear}
            month={selectedMonth}
            current={currentPerformance}
            currentLoading={loading}
            onRecomputed={loadData}
          />

          <div className="my-4 border-t"></div>

          <div className="mb-2 flex flex-wrap items-center justify-end gap-2 text-xs text-muted-foreground">
            <span>表示中は1分ごとに自動更新</span>
            <Button variant="outline" size="sm" disabled={loading || typeCalendarLoading} onClick={refreshCalendar}>
              {loading || typeCalendarLoading ? "更新中…" : "料金カレンダーを更新"}
            </Button>
          </div>
          {loading && !calendarData ? (
            <Skeleton className="h-96 w-full" />
          ) : (
            monthsData.map((monthData) => (
              <PriceCalendarSection
                key={`${monthData.year}-${monthData.month}`}
                monthData={monthData}
                totalRooms={monthData.totalRooms ?? hotel?.totalRooms ?? null}
                saleOpenDaysBefore={hotel?.saleOpenDaysBefore ?? null}
                highlightedDate={highlightedDate}
                events={events}
                onSelectRowForAnalysis={setSelectedRowForAnalysis}
                roomTypeSwitch={{
                  options: roomTypeOptions,
                  value: calendarRoomType,
                  onChange: setCalendarRoomType,
                  data: typeCalendarData,
                  loading: typeCalendarLoading && !typeCalendarData,
                  error: typeCalendarError,
                  onRetry: reloadTypeCalendar,
                }}
              />
            ))
          )}
          </div>
        </CardContent>
      </Card>

      {/* 当月のイベント情報（参照のみ。登録・取り込みは外部需要動向 — 2026-10） */}
      <EventListCard
        events={events}
        loading={eventsLoading}
        error={eventsError}
        onReload={loadEvents}
        onManage={() => setTab("ai-summary")}
      />

      <DayAnalysisDialog day={selectedRowForAnalysis} onClose={() => setSelectedRowForAnalysis(null)} />
    </div>
  )
}
