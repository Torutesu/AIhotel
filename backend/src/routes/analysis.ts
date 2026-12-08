import { Router, type Router as ExpressRouter } from 'express'
import { authenticate, requireHotelAccess } from '../middlewares/auth.js'
import { validate } from '../middlewares/validate.js'
import {
  yearQuerySchema,
  hotelIdQuerySchema,
  competitorPricesQuerySchema,
  monthQuerySchema,
  segmentCurvesQuerySchema,
  segmentCrossQuerySchema,
  freeAnalysisQuerySchema,
} from '../lib/validators.js'
import {
  getMonthlyTrend,
  getCompetitorAnalysis,
  getReviewScores,
  getChannelBreakdown,
  getRoomTypeBreakdown,
  getDayOfWeekBreakdown,
  getDailyPerformance,
  getMonthPace,
  getBookingWindows,
  getGuestCounts,
  getSegmentCurves,
  getSegmentCross,
  getStayMonthCurve,
  getFreeAnalysis,
  getDayTypeBreakdown,
} from '../controllers/analysisController.js'

export const analysisRouter: ExpressRouter = Router()

// 全エンドポイント認証必須 + hotelId のテナント分離（C-2/C-3）
analysisRouter.use(authenticate)
analysisRouter.use(
  // 各ルートの validate() より前に走るため、hotelId の型検証は
  // requireHotelAccess 側の typeof チェックに任せる（文字列以外は 400）
  requireHotelAccess((req) => req.query.hotelId)
)

// GET /api/v1/analysis/monthly?hotelId=&year=
analysisRouter.get('/monthly', validate(yearQuerySchema, 'query'), getMonthlyTrend)

// GET /api/v1/analysis/competitor?hotelId=&startDate=&endDate=
analysisRouter.get(
  '/competitor',
  validate(competitorPricesQuerySchema, 'query'),
  getCompetitorAnalysis
)

// GET /api/v1/analysis/reviews?hotelId=
analysisRouter.get('/reviews', validate(hotelIdQuerySchema, 'query'), getReviewScores)

// 対象月の実績の内訳（#88）
// GET /api/v1/analysis/channels?hotelId=&year=&month=
analysisRouter.get('/channels', validate(monthQuerySchema, 'query'), getChannelBreakdown)
// GET /api/v1/analysis/room-types?hotelId=&year=&month=
analysisRouter.get('/room-types', validate(monthQuerySchema, 'query'), getRoomTypeBreakdown)
// GET /api/v1/analysis/day-of-week?hotelId=&year=&month=
analysisRouter.get('/day-of-week', validate(monthQuerySchema, 'query'), getDayOfWeekBreakdown)
// GET /api/v1/analysis/daily-performance?hotelId=&year=&month= — 実績と日割り予算・AI の予測・前年同曜日（2026-10）
analysisRouter.get('/daily-performance', validate(monthQuerySchema, 'query'), getDailyPerformance)
// GET /api/v1/analysis/month-pace?hotelId=&year=&month= — 月の予約の積み上がり（180日前 → 結果）と予算・AI・前年の比較
analysisRouter.get('/month-pace', validate(monthQuerySchema, 'query'), getMonthPace)
// GET /api/v1/analysis/booking-windows?hotelId=&year=&month= — 予約動向（リードタイム別の予約とキャンセル。予約明細から — D-13）
analysisRouter.get('/booking-windows', validate(monthQuerySchema, 'query'), getBookingWindows)
// GET /api/v1/analysis/guest-counts?hotelId=&year=&month= — 利用人数別（予約明細から — D-13）
analysisRouter.get('/guest-counts', validate(monthQuerySchema, 'query'), getGuestCounts)

// GET /api/v1/analysis/segment-curves?hotelId=&year=&month=&by=channel|roomType — チャネル・部屋タイプごとの月の予約の積み上がり（予約明細から）
analysisRouter.get('/segment-curves', validate(segmentCurvesQuerySchema, 'query'), getSegmentCurves)

// GET /api/v1/analysis/segment-cross — セグメント別クロス分析（チャネル・地域・個人/団体・部屋タイプ・タイプグループ・マーケット・ソース）
analysisRouter.get('/segment-cross', validate(segmentCrossQuerySchema, 'query'), getSegmentCross)
// GET /api/v1/analysis/month-curve?hotelId=&year=&month= — 月単位のブッキングカーブ（予約明細から — D-13）
analysisRouter.get('/month-curve', validate(monthQuerySchema, 'query'), getStayMonthCurve)
// GET /api/v1/analysis/free?hotelId=&year=&month=&axis1=&axis2=&metric= — フリー分析（予約明細から — D-13）
analysisRouter.get('/free', validate(freeAnalysisQuerySchema, 'query'), getFreeAnalysis)
// GET /api/v1/analysis/day-type?hotelId=&year=&month= — 日のタイプ別パフォーマンス（当月以降は実績＋予約 — 2026-10）
analysisRouter.get('/day-type', validate(monthQuerySchema, 'query'), getDayTypeBreakdown)
