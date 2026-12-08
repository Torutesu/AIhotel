import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import {
  getMonthlyTrendService,
  getCompetitorAnalysisService,
  getReviewScoresService,
  getChannelBreakdownService,
  getRoomTypeBreakdownService,
  getDailyPerformanceService,
  getMonthPaceService,
} from '../services/analysisService.js'
import { getDayOfWeekBreakdownService, getDayTypeBreakdownService } from '../services/monthPerformance.js'
import {
  getBookingWindowsService,
  getGuestCountsService,
  getSegmentCurvesService,
  getStayMonthCurveService,
} from '../services/reservationAnalysis.js'
import { getFreeAnalysisService } from '../services/freeAnalysis.js'
import { getSegmentCrossService } from '../services/segmentCross.js'
import type { SegmentCrossQuery } from '../lib/validators.js'
import type { FreeAnalysisQuery } from '../lib/validators.js'

/**
 * 年間推移（月単位 — F-ANA-03）
 * GET /api/v1/analysis/monthly?hotelId=&year=
 */
export const getMonthlyTrend = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year } = req.query as unknown as { hotelId: string; year: number }
  const result = await getMonthlyTrendService(hotelId, year)
  sendSuccess(res, result)
})

/**
 * 競合分析（ホテル別販売価格 — F-ANA-02）
 * GET /api/v1/analysis/competitor?hotelId=&startDate=&endDate=
 */
export const getCompetitorAnalysis = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, startDate, endDate } = req.query as unknown as {
    hotelId: string
    startDate: Date
    endDate: Date
  }
  const result = await getCompetitorAnalysisService(hotelId, startDate, endDate)
  sendSuccess(res, result)
})

/**
 * 口コミ評価点（F-ANA-04）
 * GET /api/v1/analysis/reviews?hotelId=
 */
export const getReviewScores = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const result = await getReviewScoresService(hotelId)
  sendSuccess(res, result)
})

type MonthQuery = { hotelId: string; year: number; month: number }
type SegmentCurvesQuery = MonthQuery & { by: 'channel' | 'roomType' }

/**
 * チャネル別の実績（#88）
 * GET /api/v1/analysis/channels?hotelId=&year=&month=
 */
export const getChannelBreakdown = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as MonthQuery
  sendSuccess(res, await getChannelBreakdownService(hotelId, year, month))
})

/**
 * 部屋タイプ別の実績（#88）
 * GET /api/v1/analysis/room-types?hotelId=&year=&month=
 */
export const getRoomTypeBreakdown = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as MonthQuery
  sendSuccess(res, await getRoomTypeBreakdownService(hotelId, year, month))
})

/**
 * 曜日別パフォーマンス（#88。2026-10: 当月以降は実績＋予約、前年同曜日との比較）
 * GET /api/v1/analysis/day-of-week?hotelId=&year=&month=
 */
export const getDayOfWeekBreakdown = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as MonthQuery
  sendSuccess(res, await getDayOfWeekBreakdownService(hotelId, year, month))
})

/**
 * 日別パフォーマンス（実績と、日割り予算・AI の予測・前年同曜日 — 2026-10）
 * GET /api/v1/analysis/daily-performance?hotelId=&year=&month=
 */
export const getDailyPerformance = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as MonthQuery
  sendSuccess(res, await getDailyPerformanceService(hotelId, year, month))
})

/**
 * 月の予約の積み上がり（日別パフォーマンスの月のグラフ — 180日前 → 結果）
 * GET /api/v1/analysis/month-pace?hotelId=&year=&month=
 */
export const getMonthPace = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as MonthQuery
  sendSuccess(res, await getMonthPaceService(hotelId, year, month))
})

/**
 * 日のタイプ別パフォーマンス（平日A型など — 2026-10 PDF c分析01実績推移2）
 * GET /api/v1/analysis/day-type?hotelId=&year=&month=
 */
export const getDayTypeBreakdown = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as MonthQuery
  sendSuccess(res, await getDayTypeBreakdownService(hotelId, year, month))
})

/** GET /api/v1/analysis/booking-windows?hotelId=&year=&month= — 予約動向（リードタイム別の予約とキャンセル — D-13） */
export const getBookingWindows = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as MonthQuery
  sendSuccess(res, await getBookingWindowsService(hotelId, year, month))
})

/** GET /api/v1/analysis/guest-counts?hotelId=&year=&month= — 利用人数別（D-13） */
export const getGuestCounts = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as MonthQuery
  sendSuccess(res, await getGuestCountsService(hotelId, year, month))
})

/**
 * 月単位のブッキングカーブ（予約明細から — D-13）
 * GET /api/v1/analysis/month-curve?hotelId=&year=&month=
 */
export const getStayMonthCurve = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as MonthQuery
  sendSuccess(res, await getStayMonthCurveService(hotelId, year, month))
})

/**
 * フリー分析（予約明細から — D-13）
 * GET /api/v1/analysis/free?hotelId=&year=&month=&axis1=&axis2=&metric=
 */
export const getFreeAnalysis = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await getFreeAnalysisService(req.query as unknown as FreeAnalysisQuery))
})

/** GET /api/v1/analysis/segment-curves?hotelId=&year=&month=&by=channel|roomType — 区分ごとの月の予約の積み上がり（D-13） */
export const getSegmentCurves = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month, by } = req.query as unknown as SegmentCurvesQuery
  sendSuccess(res, await getSegmentCurvesService(hotelId, year, month, by))
})

/** GET /api/v1/analysis/segment-cross?hotelId=&from=&to=&key=&scope=&cancelled=&includeRoomType= — セグメント別クロス分析（予約明細から） */
export const getSegmentCross = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await getSegmentCrossService(req.query as unknown as SegmentCrossQuery))
})
