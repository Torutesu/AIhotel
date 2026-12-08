import rateLimit from "express-rate-limit"
import { Router, type Router as ExpressRouter } from 'express'
import { authenticate, requireRole, requireHotelAccess } from '../middlewares/auth.js'
import { validate } from '../middlewares/validate.js'
import {
  approveRanksSchema,
  monthQuerySchema,
  pricingCalendarQuerySchema,
  hotelIdQuerySchema,
  updateStrategySchema,
  recomputeForecastSchema,
  monthTargetSchema,
  createPricingLockSchema,
  createPriceBoundSchema,
  idParamSchema,
  dayInsightQuerySchema,
  daySimulationQuerySchema,
} from '../lib/validators.js'
import {
  listRankApprovals, approveRankChanges,
  getCalendar,
  getStrategy,
  updateStrategy,
  getSimulation,
  recomputeForecast,
  recomputeSimulation,
  getPricingLocks,
  createPricingLock,
  deletePricingLock,
  getPriceBounds,
  createPriceBound,
  deletePriceBound,
  getDayInsight,
  getDaySimulation,
} from '../controllers/pricingController.js'

export const pricingRouter: ExpressRouter = Router()

// 全エンドポイント認証必須（C-2）
pricingRouter.use(authenticate)

// GET /api/v1/pricing/calendar?hotelId=&year=&month=&roomTypeId=
// roomTypeId を省くと ALL（全タイプの合計）。指定するとそのタイプの数値（予算は持たないので null）
pricingRouter.get(
  '/calendar',
  validate(pricingCalendarQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getCalendar
)

// GET /api/v1/pricing/strategy?hotelId=
pricingRouter.get(
  '/strategy',
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getStrategy
)

// PUT /api/v1/pricing/strategy — 重み付け変更は MANAGER 以上（F-DP-02）
pricingRouter.put(
  '/strategy',
  requireRole('ADMIN', 'MANAGER'),
  validate(updateStrategySchema),
  requireHotelAccess((req) => req.body?.hotelId),
  updateStrategy
)

// GET /api/v1/pricing/simulation?hotelId=&year=&month=
pricingRouter.get(
  '/simulation',
  validate(monthQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getSimulation
)

// POST /api/v1/pricing/recompute — 需要予測の再計算は MANAGER 以上（F-DP-05, F-DP-03）
pricingRouter.post(
  '/recompute',
  requireRole('ADMIN', 'MANAGER'),
  validate(recomputeForecastSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  recomputeForecast
)

// POST /api/v1/pricing/simulation/recompute — 着地シミュレーションの再計算は MANAGER 以上（N-5 / F-DP-04）
pricingRouter.post(
  '/simulation/recompute',
  requireRole('ADMIN', 'MANAGER'),
  validate(monthTargetSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  recomputeSimulation
)

// 推奨を固定する期間（#17 のガードレール③）。閲覧は全ロール、登録・削除は MANAGER 以上
// GET /api/v1/pricing/locks?hotelId=
pricingRouter.get(
  '/locks',
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getPricingLocks
)

// POST /api/v1/pricing/locks
pricingRouter.post(
  '/locks',
  requireRole('ADMIN', 'MANAGER'),
  validate(createPricingLockSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  createPricingLock
)

// DELETE /api/v1/pricing/locks/:id?hotelId=
pricingRouter.delete(
  '/locks/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deletePricingLock
)

// 期間・曜日ごとの価格の幅（推奨ランクの下限・上限 — D-11）。閲覧は全ロール、登録・削除は MANAGER 以上
// GET /api/v1/pricing/bounds?hotelId=
pricingRouter.get(
  '/bounds',
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getPriceBounds
)

// POST /api/v1/pricing/bounds
pricingRouter.post(
  '/bounds',
  requireRole('ADMIN', 'MANAGER'),
  validate(createPriceBoundSchema),
  requireHotelAccess((req) => req.body?.hotelId),
  createPriceBound
)

// DELETE /api/v1/pricing/bounds/:id?hotelId=
pricingRouter.delete(
  '/bounds/:id',
  requireRole('ADMIN', 'MANAGER'),
  validate(idParamSchema, 'params'),
  validate(hotelIdQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  deletePriceBound
)


// 日のAI分析（2026-10）。閲覧と保存しない試算なので全ロール
// GET /api/v1/pricing/day-insight?hotelId=&date=
pricingRouter.get(
  '/day-insight',
  validate(dayInsightQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getDayInsight
)

// GET /api/v1/pricing/day-simulation?hotelId=&date=&rank=
pricingRouter.get(
  '/day-simulation',
  validate(daySimulationQuerySchema, 'query'),
  requireHotelAccess((req) => req.query.hotelId),
  getDaySimulation
)

pricingRouter.get('/rank-approvals', validate(monthQuerySchema, 'query'), requireHotelAccess(req => req.query.hotelId), listRankApprovals)
pricingRouter.post('/rank-approvals', requireRole('ADMIN', 'MANAGER'), rateLimit({ windowMs: 15*60*1000, max: 10, skipSuccessfulRequests: true, keyGenerator: req => req.user!.userId, message: { success: false, error: '確認回数の上限に達しました。しばらくして再度お試しください' } }), validate(approveRanksSchema), requireHotelAccess(req => req.body?.hotelId), approveRankChanges)
