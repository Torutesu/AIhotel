import { Router, type Router as ExpressRouter } from 'express'
import { authenticateIntegrationKey, bindHotelFromIntegrationKey } from '../middlewares/integrationAuth.js'
import { validate } from '../middlewares/validate.js'
import { importDailyDataSchema, importOtbSchema, importReservationsSchema } from '../lib/validators.js'
import { importDailyData, importOtb, importReservations } from '../controllers/importsController.js'
import { getIntegrationStatus } from '../controllers/integrationKeysController.js'

/**
 * 連携キーの受け口（#141 — 最小版）。ホテルの PC の取得プログラムが、人のログインなしで呼ぶ。
 *
 * 認証は authenticate（人の JWT）ではなく authenticateIntegrationKey（連携キー）。
 * 鍵は1つのホテルに固定されていて、本文の hotelId は鍵のホテルに揃える（別のホテルなら 403）。
 * 入力の形・取り込みの処理・監査ログは、人の取り込み（/api/v1/imports）と同じものを使う。
 */
export const integrationsRouter: ExpressRouter = Router()

integrationsRouter.use(authenticateIntegrationKey)

// GET /api/v1/integrations/status — 鍵と回線の確認
integrationsRouter.get('/status', getIntegrationStatus)

// POST /api/v1/integrations/imports/reservations — 予約明細（D-13）
integrationsRouter.post(
  '/imports/reservations',
  bindHotelFromIntegrationKey,
  validate(importReservationsSchema),
  importReservations
)

// POST /api/v1/integrations/imports/otb — その時点の予約積上室数（#24 E2）
integrationsRouter.post('/imports/otb', bindHotelFromIntegrationKey, validate(importOtbSchema), importOtb)

// POST /api/v1/integrations/imports/daily-data — 日次実績（#82）
integrationsRouter.post(
  '/imports/daily-data',
  bindHotelFromIntegrationKey,
  validate(importDailyDataSchema),
  importDailyData
)
