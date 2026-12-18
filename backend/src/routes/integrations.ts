import { postSiteControllerCapture } from '../controllers/siteControllerCaptureController.js'
import { siteControllerCaptureSchema } from '../lib/validators.js'
import { stageCapture, commitCapture } from '../controllers/reservationCaptureController.js'
import { reservationCaptureChunkSchema, reservationCaptureCommitSchema } from '../lib/validators.js'
import express, { Router, type Router as ExpressRouter } from 'express'
import { importGroups } from '../controllers/groupsAndChannelsController.js'
import { authenticateIntegrationKey, bindHotelFromIntegrationKey } from '../middlewares/integrationAuth.js'
import { validate } from '../middlewares/validate.js'
import {
  importDailyDataSchema,
  importDailyRoomDataSchema,
  importOtaChannelDataSchema,
  importOtbSchema,
  importReservationsWithBatchSchema,
  importRoomClosuresSchema,
  importGroupBookingsSchema,
  integrationRunReportSchema,
  importOtaPromotionsSchema,
  importCompetitorPricesSchema,
  importBookingCurveSchema,
  importReviewScoresSchema,
} from '../lib/validators.js'
import { importOtaPromotions } from '../controllers/otaPromotionsController.js'
import { importRoomClosures } from '../controllers/roomClosuresController.js'
import { importBookingCurve, importCompetitorPrices, importDailyData, importDailyRoomData, importOtaChannelData, importOtb, importReservationsIntegration, importReviewScores } from '../controllers/importsController.js'
import { getIntegrationStatus, reportIntegrationRun } from '../controllers/integrationKeysController.js'
import { recordIntegrationRun } from '../middlewares/integrationRunRecorder.js'

/**
 * 連携キーの受け口（#141 — 最小版）。ホテルの PC の取得プログラムが、人のログインなしで呼ぶ。
 *
 * 認証は authenticate（人の JWT）ではなく authenticateIntegrationKey（連携キー）。
 * 鍵は1つのホテルに固定されていて、本文の hotelId は鍵のホテルに揃える（別のホテルなら 403）。
 * 入力の形・取り込みの処理・監査ログは、人の取り込み（/api/v1/imports）と同じものを使う。
 * 取り込みは1回ごとに受信の記録（IntegrationRun）に残す（成功・失敗とも。届かないときの通知に使う）。
 */
export const integrationsRouter: ExpressRouter = Router()

integrationsRouter.use(authenticateIntegrationKey)
// 本文は鍵を確かめてから読む（app.ts はここの本文を読まない）。予約明細は62日分・1万行まで送れて、
// 1MB では足りないので 10MB まで（はいむるぶし導入計画 P0-5）。
// 取り込みでは受信の記録（recordIntegrationRun）の後に読む。本文が大きすぎる（413）・JSON が壊れている（400）ときも、
// エラーの応答が記録に残る（PC 側の送り方の誤りに画面で気づける）
const jsonBody = express.json({ limit: '10mb' })

// GET /api/v1/integrations/status — 鍵と回線の確認
integrationsRouter.get('/status', getIntegrationStatus)

// POST /api/v1/integrations/imports/reservations — 予約明細（D-13）
integrationsRouter.post(
  '/imports/reservations',
  recordIntegrationRun('reservations'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importReservationsWithBatchSchema),
  importReservationsIntegration
)

// POST /api/v1/integrations/imports/otb — その時点の予約積上室数（#24 E2）
integrationsRouter.post(
  '/imports/otb',
  recordIntegrationRun('otb'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importOtbSchema),
  importOtb
)

// POST /api/v1/integrations/imports/daily-data — 日次実績（#82）
integrationsRouter.post(
  '/imports/daily-data',
  recordIntegrationRun('daily-data'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importDailyDataSchema),
  importDailyData
)

// POST /api/v1/integrations/imports/daily-room-data — 部屋タイプ別の日次実績（R-4-4）
integrationsRouter.post(
  '/imports/daily-room-data',
  recordIntegrationRun('daily-room-data'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importDailyRoomDataSchema),
  importDailyRoomData
)

// POST /api/v1/integrations/imports/ota-channel-data — チャネル別の日次実績（R-4-4）
integrationsRouter.post(
  '/imports/ota-channel-data',
  recordIntegrationRun('ota-channel-data'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importOtaChannelDataSchema),
  importOtaChannelData
)

// POST /api/v1/integrations/imports/room-closures — PMS の故障部屋（販売停止 — P1-3）
integrationsRouter.post(
  '/imports/room-closures',
  recordIntegrationRun('room-closures'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importRoomClosuresSchema),
  importRoomClosures
)

// POST /api/v1/integrations/imports/groups — PMS の団体（団体コード・種別・代理店・確度 — P1-4）
integrationsRouter.post(
  '/imports/groups',
  recordIntegrationRun('groups'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importGroupBookingsSchema),
  importGroups
)

// POST /api/v1/integrations/imports/ota-promotions — OTA の実績管理画面の販促と、OTA ごとの取得の結果（c分析06）
integrationsRouter.post(
  '/imports/ota-promotions',
  recordIntegrationRun('ota-promotions'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importOtaPromotionsSchema),
  importOtaPromotions
)

// POST /api/v1/integrations/imports/competitor-prices — 取得 PC が OTA の画面から読んだ競合価格（#9。人の取り込みと同じ形）
integrationsRouter.post(
  '/imports/competitor-prices',
  recordIntegrationRun('competitor-prices'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importCompetitorPricesSchema),
  importCompetitorPrices
)

// POST /api/v1/integrations/imports/booking-curve — 過去の予約積上の一括取り込み（立ち上げのとき。D-13）
integrationsRouter.post(
  '/imports/booking-curve',
  recordIntegrationRun('booking-curve'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importBookingCurveSchema),
  importBookingCurve
)


// POST /api/v1/integrations/imports/review-scores — 口コミ評価点（人の取り込みと同じ形。自動収集そのものではない）
integrationsRouter.post(
  '/imports/review-scores',
  recordIntegrationRun('review-scores'),
  jsonBody,
  bindHotelFromIntegrationKey,
  validate(importReviewScoresSchema),
  importReviewScores
)

// POST /api/v1/integrations/runs — 取得 PC からの実行の報告（成功・失敗・中断）。
// PMS の夜間バッチが終わっていなくて取得を始めなかったときも、ここに ABORTED で送る
integrationsRouter.post('/runs', jsonBody, bindHotelFromIntegrationKey, validate(integrationRunReportSchema), reportIntegrationRun)

// Dedicated PMS capture protocol. No live data changes until every chunk is committed.
// 分割の受信は予備データなので「届いた」に数えず、確定の成功だけを予約明細の受信として記録する
integrationsRouter.post('/imports/reservation-snapshots', recordIntegrationRun('reservation-stage'), jsonBody, bindHotelFromIntegrationKey, validate(reservationCaptureChunkSchema), stageCapture)
integrationsRouter.post('/imports/reservation-snapshots/commit', recordIntegrationRun('reservations'), jsonBody, bindHotelFromIntegrationKey, validate(reservationCaptureCommitSchema), commitCapture)

integrationsRouter.post('/imports/site-controller-rates', recordIntegrationRun('site-controller-rates'), jsonBody, bindHotelFromIntegrationKey, validate(siteControllerCaptureSchema), postSiteControllerCapture)
