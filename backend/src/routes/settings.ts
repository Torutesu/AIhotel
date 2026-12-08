import { Router, type Router as ExpressRouter } from 'express'
import { authenticate, requireRole, requireHotelAccess } from '../middlewares/auth.js'
import { validate } from '../middlewares/validate.js'
import {
  hotelIdQuerySchema,
  yearQuerySchema,
  idParamSchema,
  createPriceRankSchema,
  updatePriceRankSchema,
  updateHotelSettingsSchema,
  upsertBudgetsSchema,
  upsertDailyBudgetsSchema,
  monthQuerySchema,
  createCompetitorSchema,
  updateCompetitorSchema,
  createRoomTypeSchema,
  updateRoomTypeSchema,
  upsertIntegrationSchema,
  integrationKindParamSchema,
  copyHotelSettingsSchema,
  updateIpRestrictionSchema,
  createIntegrationKeySchema,
  integrationRunsQuerySchema,
  createRoomClosureSchema,
  updateRoomClosureSchema,
  roomClosuresQuerySchema,
  setDayClassSchema,
  dayClassesQuerySchema,
  otaPromotionSchema,
  otaPromotionsQuerySchema,
  otaAccountSchema,
  groupBookingSchema,
  groupBookingsQuerySchema,
  salesChannelSchema,
} from '../lib/validators.js'
import { getIntegrationKeys, createIntegrationKey, revokeIntegrationKey, getIntegrationRuns } from '../controllers/integrationKeysController.js'
import { getIpRestriction, updateIpRestriction } from '../controllers/ipRestrictionController.js'
import {
  createOtaPromotion,
  deleteOtaAccount,
  deleteOtaPromotion,
  getOtaAccounts,
  getOtaPromotions,
  requestOtaRefresh,
  updateOtaPromotion,
  upsertOtaAccount,
} from '../controllers/otaPromotionsController.js'
import { getRoomClosures, createRoomClosure, updateRoomClosure, deleteRoomClosure } from '../controllers/roomClosuresController.js'
import { getDayClasses, setDayClass } from '../controllers/dayClassesController.js'
import {
  getGroups,
  createGroup,
  updateGroup,
  deleteGroup,
  getSalesChannels,
  createSalesChannel,
  updateSalesChannel,
  deleteSalesChannel,
} from '../controllers/groupsAndChannelsController.js'
import {
  getIntegrations,
  upsertIntegration,
  deleteIntegration,
  copyHotelSettings,
} from '../controllers/hotelSetupController.js'
import {
  getPriceRanks,
  createPriceRank,
  updatePriceRank,
  deletePriceRank,
  updateHotelSettings,
  getBudgets,
  putBudgets,
  getDailyBudgets,
  putDailyBudgets,
  getCompetitors,
  getCompetitorFetchStatus,
  createCompetitor,
  updateCompetitor,
  deleteCompetitor,
  getRoomTypes,
  createRoomType,
  updateRoomType,
  deleteRoomType,
} from '../controllers/settingsController.js'

export const settingsRouter: ExpressRouter = Router()

// 全エンドポイント認証必須（C-2）
settingsRouter.use(authenticate)

// GET /api/v1/settings/price-ranks?hotelId=
settingsRouter.get(
  '/price-ranks',
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getPriceRanks
)

// 設定変更は MANAGER 以上（要件定義書 §4）
settingsRouter.post(
  '/price-ranks',
  requireRole('ADMIN', 'MANAGER'),
  validate(createPriceRankSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  createPriceRank
)

settingsRouter.put(
  '/price-ranks/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  validate(updatePriceRankSchema),
  requireHotelAccess((req) => req.query.hotelId),
  updatePriceRank
)

settingsRouter.delete(
  '/price-ranks/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deletePriceRank
)

// PUT /api/v1/settings/hotel/:id — ホテル設定（名称・週末定義等）変更は MANAGER 以上（F-SET-01）
settingsRouter.put(
  '/hotel/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(updateHotelSettingsSchema),
  requireHotelAccess((req) => req.params.id),
  updateHotelSettings
)

// ======================================
// 月次予算（N-1 / F-SET-04）
// ======================================

// GET /api/v1/settings/budgets?hotelId=&year=
// 1〜12月ぶんを必ず返す（未登録の月は budget: null）
settingsRouter.get(
  '/budgets',
  validate(yearQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getBudgets
)

// PUT /api/v1/settings/budgets — 年単位の一括更新は MANAGER 以上
settingsRouter.put(
  '/budgets',
  requireRole('ADMIN', 'MANAGER'),
  validate(upsertBudgetsSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  putBudgets
)

// GET /api/v1/settings/daily-budgets?hotelId=&year=&month= — 日別の予算（D-13）
settingsRouter.get(
  '/daily-budgets',
  validate(monthQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getDailyBudgets
)

// PUT /api/v1/settings/daily-budgets — 日別の予算の登録・解除は MANAGER 以上
settingsRouter.put(
  '/daily-budgets',
  requireRole('ADMIN', 'MANAGER'),
  validate(upsertDailyBudgetsSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  putDailyBudgets
)

// ======================================
// 競合ホテル（N-2 / F-SET-03）
// ======================================

// GET /api/v1/settings/competitors?hotelId=
settingsRouter.get(
  '/competitors',
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getCompetitors
)

// GET /api/v1/settings/competitors/fetch-status?hotelId= — 取得元ごとの取得状況（#9 段階C）
settingsRouter.get(
  '/competitors/fetch-status',
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getCompetitorFetchStatus
)

settingsRouter.post(
  '/competitors',
  requireRole('ADMIN', 'MANAGER'),
  validate(createCompetitorSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  createCompetitor
)

settingsRouter.put(
  '/competitors/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  validate(updateCompetitorSchema),
  requireHotelAccess((req) => req.query.hotelId),
  updateCompetitor
)

settingsRouter.delete(
  '/competitors/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deleteCompetitor
)

// ======================================
// 部屋タイプ（#81）
// ======================================

// GET /api/v1/settings/room-types?hotelId=
settingsRouter.get(
  '/room-types',
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getRoomTypes
)

settingsRouter.post(
  '/room-types',
  requireRole('ADMIN', 'MANAGER'),
  validate(createRoomTypeSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  createRoomType
)

settingsRouter.put(
  '/room-types/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  validate(updateRoomTypeSchema),
  requireHotelAccess((req) => req.query.hotelId),
  updateRoomType
)

settingsRouter.delete(
  '/room-types/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deleteRoomType
)

// ======================================
// 販売停止（故障・改装・休館 — はいむるぶし導入計画 P1-3）。閲覧は全ロール、変更は MANAGER 以上
// ======================================

// 日の区分の手動指定（休前日・休日・平日）。閲覧は全ロール、指定は MANAGER 以上
// GET /api/v1/settings/day-classes?hotelId=&from=&to=
settingsRouter.get('/day-classes', validate(dayClassesQuerySchema, 'query'), requireHotelAccess((req) => req.query.hotelId), getDayClasses)
// PUT /api/v1/settings/day-classes（1日分。dayClass: null で自動に戻す）
settingsRouter.put(
  '/day-classes',
  requireRole('ADMIN', 'MANAGER'),
  validate(setDayClassSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  setDayClass
)

// GET /api/v1/settings/room-closures?hotelId=&from=&to=
settingsRouter.get(
  '/room-closures',
  validate(roomClosuresQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getRoomClosures
)

settingsRouter.post(
  '/room-closures',
  requireRole('ADMIN', 'MANAGER'),
  validate(createRoomClosureSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  createRoomClosure
)

settingsRouter.put(
  '/room-closures/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(updateRoomClosureSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  updateRoomClosure
)

settingsRouter.delete(
  '/room-closures/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deleteRoomClosure
)

// OTA 販促（c分析06）と OTA のアカウント（取得元）。閲覧は全ロール、変更・取り直しの依頼は MANAGER 以上
// GET /api/v1/settings/ota-promotions?hotelId=&from=
settingsRouter.get('/ota-promotions', validate(otaPromotionsQuerySchema, 'query'), requireHotelAccess((req) => req.query.hotelId), getOtaPromotions)
settingsRouter.post(
  '/ota-promotions',
  requireRole('ADMIN', 'MANAGER'),
  validate(otaPromotionSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  createOtaPromotion
)
settingsRouter.put(
  '/ota-promotions/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(otaPromotionSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  updateOtaPromotion
)
settingsRouter.delete(
  '/ota-promotions/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deleteOtaPromotion
)
// GET /api/v1/settings/ota-accounts?hotelId=
settingsRouter.get('/ota-accounts', validate(hotelIdQuerySchema, 'query'), requireHotelAccess((req) => req.query.hotelId), getOtaAccounts)
settingsRouter.put(
  '/ota-accounts',
  requireRole('ADMIN', 'MANAGER'),
  validate(otaAccountSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  upsertOtaAccount
)
settingsRouter.delete(
  '/ota-accounts/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deleteOtaAccount
)
settingsRouter.post(
  '/ota-accounts/:id/refresh',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  requestOtaRefresh
)

// 団体（P1-4）。閲覧は全ロール、変更は MANAGER 以上
// GET /api/v1/settings/groups?hotelId=&from=&to=
settingsRouter.get('/groups', validate(groupBookingsQuerySchema, 'query'), requireHotelAccess((req) => req.query.hotelId), getGroups)
settingsRouter.post('/groups', requireRole('ADMIN', 'MANAGER'), validate(groupBookingSchema), requireHotelAccess((req) => req.body?.hotelId), createGroup)
settingsRouter.put(
  '/groups/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(groupBookingSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  updateGroup
)
settingsRouter.delete(
  '/groups/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deleteGroup
)

// 販売チャネルのマスタ（P1-5、A-06）。閲覧は全ロール、変更は MANAGER 以上
// GET /api/v1/settings/sales-channels?hotelId=
settingsRouter.get('/sales-channels', validate(hotelIdQuerySchema, 'query'), requireHotelAccess((req) => req.query.hotelId), getSalesChannels)
settingsRouter.post(
  '/sales-channels',
  requireRole('ADMIN', 'MANAGER'),
  validate(salesChannelSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  createSalesChannel
)
settingsRouter.put(
  '/sales-channels/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(salesChannelSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  updateSalesChannel
)
settingsRouter.delete(
  '/sales-channels/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deleteSalesChannel
)

// 連携先（PMS・サイトコントローラー）の記録（#13）。閲覧は全ロール、変更は MANAGER 以上
// GET /api/v1/settings/integrations?hotelId=
settingsRouter.get(
  '/integrations',
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getIntegrations
)

// PUT /api/v1/settings/integrations
settingsRouter.put(
  '/integrations',
  requireRole('ADMIN', 'MANAGER'),
  validate(upsertIntegrationSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  upsertIntegration
)

// DELETE /api/v1/settings/integrations/:kind?hotelId=
settingsRouter.delete(
  '/integrations/:kind',
  requireRole('ADMIN', 'MANAGER'),
  validate(integrationKindParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deleteIntegration
)

// 連携キー（#141 — 受け口の最小版）。ホテルの PC の取得プログラムが使う鍵。発行・失効・一覧は ADMIN（と運営）だけ
// GET /api/v1/settings/integration-keys?hotelId=
settingsRouter.get(
  '/integration-keys',
  requireRole('ADMIN'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getIntegrationKeys
)

// POST /api/v1/settings/integration-keys
settingsRouter.post(
  '/integration-keys',
  requireRole('ADMIN'),
  validate(createIntegrationKeySchema),
  requireHotelAccess((req) => req.body?.hotelId),
  createIntegrationKey
)

// DELETE /api/v1/settings/integration-keys/:id?hotelId=
settingsRouter.delete(
  '/integration-keys/:id',
  requireRole('ADMIN'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  revokeIntegrationKey
)

// 受信の記録（#141・#144）。最後に届いた日時と PC からの報告。ADMIN・MANAGER（と運営）
// GET /api/v1/settings/integration-runs?hotelId=&limit=
settingsRouter.get(
  '/integration-runs',
  requireRole('ADMIN', 'MANAGER'),
  validate(integrationRunsQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getIntegrationRuns
)

// POST /api/v1/settings/copy-from — 既存ホテルから設定を複製（#13）。
// 複製元・複製先の両方にアクセスできる管理者（テナント全体を見る ADMIN か運営）だけが使える
settingsRouter.post(
  '/copy-from',
  requireRole('ADMIN'),
  validate(copyHotelSettingsSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  requireHotelAccess((req) => req.body?.sourceHotelId),
  copyHotelSettings
)

// ======================================
// IP 制限（#12）— テナント単位。テナントの管理者だけが読み書きする
// ======================================

// GET /api/v1/settings/ip-restriction
settingsRouter.get('/ip-restriction', requireRole('ADMIN'), getIpRestriction)

// PUT /api/v1/settings/ip-restriction
settingsRouter.put('/ip-restriction', requireRole('ADMIN'), validate(updateIpRestrictionSchema), updateIpRestriction)
