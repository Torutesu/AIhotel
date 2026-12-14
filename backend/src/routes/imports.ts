import { Router, type Router as ExpressRouter } from 'express'
import { authenticate, requireHotelAccess, requireRole } from '../middlewares/auth.js'
import { validate } from '../middlewares/validate.js'
import { importBookingCurveSchema, importReservationsWithBatchSchema, importCompetitorPricesSchema, importDailyDataSchema, importDailyRoomDataSchema, importOtaChannelDataSchema, importOtbSchema, importReviewScoresSchema } from '../lib/validators.js'
import { importBookingCurve, importReservations, importCompetitorPrices, importDailyData, importDailyRoomData, importOtaChannelData, importOtb, importReviewScores } from '../controllers/importsController.js'

// 実績データの取り込み（#82）。PMS 連携までのつなぎで、MANAGER 以上だけが実行できる
export const importsRouter: ExpressRouter = Router()

importsRouter.use(authenticate)

// POST /api/v1/imports/daily-data
importsRouter.post(
  '/daily-data',
  requireRole('ADMIN', 'MANAGER'),
  validate(importDailyDataSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  importDailyData
)

// POST /api/v1/imports/daily-room-data — 部屋タイプ別の日次実績（R-4-4）
importsRouter.post(
  '/daily-room-data',
  requireRole('ADMIN', 'MANAGER'),
  validate(importDailyRoomDataSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  importDailyRoomData
)

// POST /api/v1/imports/ota-channel-data — チャネル別の日次実績（R-4-4）
importsRouter.post(
  '/ota-channel-data',
  requireRole('ADMIN', 'MANAGER'),
  validate(importOtaChannelDataSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  importOtaChannelData
)

// POST /api/v1/imports/competitor-prices — 競合価格（#9）
importsRouter.post(
  '/competitor-prices',
  requireRole('ADMIN', 'MANAGER'),
  validate(importCompetitorPricesSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  importCompetitorPrices
)

// POST /api/v1/imports/otb — その時点の予約積上室数（#24 E2）。提供側が毎日自動で呼ぶ
importsRouter.post(
  '/otb',
  requireRole('ADMIN', 'MANAGER'),
  validate(importOtbSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  importOtb
)

// POST /api/v1/imports/booking-curve — 過去の予約積上の一括取り込み（D-13 — 立ち上げ）。MANAGER 以上
importsRouter.post(
  '/booking-curve',
  requireRole('ADMIN', 'MANAGER'),
  validate(importBookingCurveSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  importBookingCurve
)

// POST /api/v1/imports/reservations — 予約明細から過去の予約の推移を作る（D-13）。MANAGER 以上
importsRouter.post(
  '/reservations',
  requireRole('ADMIN', 'MANAGER'),
  validate(importReservationsWithBatchSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  importReservations
)

// POST /api/v1/imports/review-scores — 口コミ評価点（F-ANA-04 / R-4-4）。MANAGER 以上
importsRouter.post(
  '/review-scores',
  requireRole('ADMIN', 'MANAGER'),
  validate(importReviewScoresSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  importReviewScores
)
