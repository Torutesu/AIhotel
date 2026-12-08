// 分析タブの内訳 API（#88）。index.ts の api オブジェクトに展開されるので、画面からは api.xxx で呼ぶ。

import { rawRequest, withDemoFallback } from "./client"
import { mockChannelBreakdown, mockRoomTypeBreakdown } from "./demo-data"
import { mockDailyPerformance, mockDayOfWeekBreakdown, mockDayTypeBreakdown, mockMonthPace } from "./demo-revenue"
import { mockBookingWindows, mockFreeAnalysis, mockGuestCounts, mockMonthCurve } from "./demo-reservations"
import type {
  BookingWindows,
  ChannelBreakdown,
  DailyPerformance,
  DayOfWeekBreakdown,
  DayTypeBreakdown,
  FreeAnalysis,
  FreeAnalysisAxis,
  FreeAnalysisMetric,
  GuestCounts,
  MonthCurve,
  MonthPace,
  RoomTypeBreakdown,
  SegmentCurves,
  SegmentCross,
  CrossKey,
  CrossScope,
  AnalysisPreference,
} from "./types"

const monthQuery = (hotelId: string, year: number, month: number) =>
  `hotelId=${encodeURIComponent(hotelId)}&year=${year}&month=${month}`

export const analysisEndpoints = {
  /** 予約動向（リードタイム別の予約とキャンセル。予約明細から — D-13） */
  bookingWindows(hotelId: string, year: number, month: number): Promise<BookingWindows> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/booking-windows?${monthQuery(hotelId, year, month)}`),
      () => mockBookingWindows(year, month)
    )
  },

  /** 利用人数別（予約明細から — D-13） */
  guestCounts(hotelId: string, year: number, month: number): Promise<GuestCounts> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/guest-counts?${monthQuery(hotelId, year, month)}`),
      () => mockGuestCounts(year, month)
    )
  },

  /** 月単位のブッキングカーブ（予約明細から — D-13） */
  monthCurve(hotelId: string, year: number, month: number): Promise<MonthCurve> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/month-curve?${monthQuery(hotelId, year, month)}`),
      () => mockMonthCurve(year, month)
    )
  },

  /** フリー分析（予約明細から — D-13） */
  freeAnalysis(
    hotelId: string,
    year: number,
    month: number,
    axis1: FreeAnalysisAxis,
    axis2: Exclude<FreeAnalysisAxis, "date"> | null,
    metric: FreeAnalysisMetric
  ): Promise<FreeAnalysis> {
    const axis2Param = axis2 ? `&axis2=${axis2}` : ""
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/free?${monthQuery(hotelId, year, month)}&axis1=${axis1}${axis2Param}&metric=${metric}`),
      () => mockFreeAnalysis(year, month, axis1, axis2, metric)
    )
  },

  /** チャネル別の実績（対象月。前月比つき） */
  channelBreakdown(hotelId: string, year: number, month: number): Promise<ChannelBreakdown> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/channels?${monthQuery(hotelId, year, month)}`),
      () => mockChannelBreakdown(hotelId, year, month)
    )
  },

  /** チャネル・部屋タイプごとの月の予約の積み上がり（予約明細から）。デモでは区分なし（サンプルの形を出す） */
  segmentCurves(hotelId: string, year: number, month: number, by: "channel" | "roomType"): Promise<SegmentCurves> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/segment-curves?${monthQuery(hotelId, year, month)}&by=${by}`),
      () => ({ by, reservations: 0, segments: [] })
    )
  },

  /** セグメント別クロス分析（予約明細から）。デモでは空（取り込みの案内を出す） */
  segmentCross(
    hotelId: string,
    q: { from: string; to: string; key: CrossKey; scope: CrossScope; cancelled?: boolean; includeRoomType?: boolean },
  ): Promise<SegmentCross> {
    const params = new URLSearchParams({
      hotelId,
      from: q.from,
      to: q.to,
      key: q.key,
      scope: q.scope,
      cancelled: String(q.cancelled ?? false),
      includeRoomType: String(q.includeRoomType ?? false),
    })
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/segment-cross?${params.toString()}`),
      () => ({ ...q, cancelled: q.cancelled ?? false, includeRoomType: q.includeRoomType ?? false, reservations: 0, rows: [], daily: [], totalRoomNights: 0 })
    )
  },

  /** セグメント別クロス分析の設定（本人の分）。未保存なら analysis は null */
  analysisPreference(hotelId: string): Promise<{ hotelId: string; analysis: AnalysisPreference | null }> {
    return withDemoFallback(() => rawRequest(`/api/v1/preferences/analysis?hotelId=${hotelId}`), () => ({ hotelId, analysis: null }))
  },

  saveAnalysisPreference(hotelId: string, analysis: AnalysisPreference): Promise<{ hotelId: string; analysis: AnalysisPreference | null }> {
    return rawRequest("/api/v1/preferences/analysis", { method: "PUT", body: JSON.stringify({ hotelId, analysis }) })
  },

  /** 部屋タイプ別の実績（対象月） */
  roomTypeBreakdown(hotelId: string, year: number, month: number): Promise<RoomTypeBreakdown> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/room-types?${monthQuery(hotelId, year, month)}`),
      () => mockRoomTypeBreakdown(hotelId, year, month)
    )
  },

  /** 曜日別パフォーマンス（対象月。前月以前は実績、当月以降は実績＋予約。週末はホテルの週末定義） */
  dayOfWeekBreakdown(hotelId: string, year: number, month: number): Promise<DayOfWeekBreakdown> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/day-of-week?${monthQuery(hotelId, year, month)}`),
      () => mockDayOfWeekBreakdown(hotelId, year, month)
    )
  },

  /** 日のタイプ別パフォーマンス（平日A型など。曜日別と同じ項目） */
  dayTypeBreakdown(hotelId: string, year: number, month: number): Promise<DayTypeBreakdown> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/day-type?${monthQuery(hotelId, year, month)}`),
      () => mockDayTypeBreakdown(hotelId, year, month)
    )
  },

  /** 日別パフォーマンス（実績と、日割り予算・AI の予測・前年同曜日 — 2026-10） */
  dailyPerformance(hotelId: string, year: number, month: number): Promise<DailyPerformance> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/daily-performance?${monthQuery(hotelId, year, month)}`),
      () => mockDailyPerformance(hotelId, year, month)
    )
  },

  /** 月の予約の積み上がり（180日前 → 結果）と予算・AI の予測・前年同曜日 — 日別パフォーマンスの月のグラフ */
  monthPace(hotelId: string, year: number, month: number): Promise<MonthPace> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/analysis/month-pace?${monthQuery(hotelId, year, month)}`),
      () => mockMonthPace(hotelId, year, month)
    )
  },
}
