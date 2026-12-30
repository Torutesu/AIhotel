import { withRateChecks } from '../services/facilityOps.js'
import { getRankApprovals, approveRanks } from "../services/rankApprovalService.js"
import type { ApproveRanksRequest } from "@hotel-revenue-system/shared/types"
import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendDeleted, sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import {
  getPricingCalendarService,
  getStrategyService,
  updateStrategyService,
  getSimulationService,
  recomputeSimulationService,
  listPricingLocksService,
  createPricingLockService,
  deletePricingLockService,
  listPriceBoundsService,
  createPriceBoundService,
  deletePriceBoundService,
} from '../services/pricingService.js'
import { recomputeForecastService } from '../services/forecast/forecastService.js'
import { getDayInsightService, getDaySimulationService } from '../services/dayInsightService.js'
import type { CreatePriceBoundInput, CreatePricingLockInput, MonthTargetInput, UpdateStrategyInput } from '../lib/validators.js'

/**
 * 日別価格カレンダー
 * GET /api/v1/pricing/calendar?hotelId=&year=&month=
 */
export const getCalendar = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month, roomTypeId } = req.query as unknown as {
    hotelId: string
    year: number
    month: number
    roomTypeId?: string
  }
  const result = await getPricingCalendarService(hotelId, year, month, roomTypeId)
  sendSuccess(res, result)
})

/**
 * 価格戦略の重み付け取得
 * GET /api/v1/pricing/strategy?hotelId=
 */
export const getStrategy = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const result = await getStrategyService(hotelId)
  sendSuccess(res, result)
})

/**
 * 価格戦略の重み付け更新（MANAGER 以上・監査対象 — F-DP-02）
 * PUT /api/v1/pricing/strategy
 */
export const updateStrategy = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, ...input } = req.body as UpdateStrategyInput
  const { before, after } = await updateStrategyService(hotelId, input, req.user!.userId)
  await writeAuditLog({
    tenantId: after.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'PricingStrategyConfig',
    entityId: after.id,
    oldValue: before,
    newValue: after,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, after, 200, '価格戦略を更新しました')
})

/**
 * 月間着地シミュレーション
 * GET /api/v1/pricing/simulation?hotelId=&year=&month=
 */
export const getSimulation = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as {
    hotelId: string
    year: number
    month: number
  }
  const result = await getSimulationService(hotelId, year, month)
  sendSuccess(res, result)
})

/**
 * 需要予測の再計算（ADMIN/MANAGER・監査対象 — F-DP-05）
 * ルールベース予測で AiPriceRecommendation を再生成する。
 * F-DP-03（AI予測値へのリセット）のバックエンドとしても機能する。
 * POST /api/v1/pricing/recompute
 */
export const recomputeForecast = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, startDate, endDate } = req.body as {
    hotelId: string
    startDate?: Date
    endDate?: Date
  }
  const result = await recomputeForecastService(hotelId, startDate, endDate)
  await writeAuditLog({
    tenantId: result.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'AiPriceRecommendation',
    entityId: hotelId,
    newValue: result,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, result, 200, `需要予測を再計算しました（${result.count}件）`)
})

/**
 * 月間着地シミュレーションの再計算（MANAGER 以上・監査対象 — N-5 / F-DP-04）
 * POST /api/v1/pricing/simulation/recompute
 * body: { hotelId, year, month }
 *
 * 実績（DailyData）＋ AI 予測（AiPriceRecommendation）から着地見込みを組み直す。
 * 同一 (hotelId, year, month) に対して冪等。
 */
export const recomputeSimulation = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.body as MonthTargetInput
  const result = await recomputeSimulationService(hotelId, year, month)

  await writeAuditLog({
    tenantId: result.simulation.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'MonthlyLandingSimulation',
    entityId: result.simulation.id,
    newValue: result.simulation,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })

  sendSuccess(
    res,
    result,
    200,
    `着地シミュレーションを再計算しました（実績${result.actualDays}日＋予測${result.predictedDays}日）`
  )
})

/**
 * 推奨を固定する期間（#17）
 * GET /api/v1/pricing/locks?hotelId=
 */
export const getPricingLocks = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  sendSuccess(res, await listPricingLocksService(hotelId))
})

/** POST /api/v1/pricing/locks */
export const createPricingLock = asyncHandler(async (req: Request, res: Response) => {
  const lock = await createPricingLockService(req.body as CreatePricingLockInput, req.user!.userId)
  await writeAuditLog({
    tenantId: lock.tenantId,
    userId: req.user!.userId,
    action: 'CREATE',
    entity: 'PricingLockPeriod',
    entityId: lock.id,
    newValue: lock,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, lock, 201, '推奨を固定する期間を登録しました')
})

/** DELETE /api/v1/pricing/locks/:id?hotelId= */
export const deletePricingLock = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const deleted = await deletePricingLockService(req.params.id, hotelId)
  await writeAuditLog({
    tenantId: deleted.tenantId,
    userId: req.user!.userId,
    action: 'DELETE',
    entity: 'PricingLockPeriod',
    entityId: deleted.id,
    oldValue: deleted,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendDeleted(res)
})

/** GET /api/v1/pricing/bounds?hotelId=（期間・曜日ごとの価格の幅 — D-11） */
export const getPriceBounds = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  sendSuccess(res, await listPriceBoundsService(hotelId))
})

/** POST /api/v1/pricing/bounds */
export const createPriceBound = asyncHandler(async (req: Request, res: Response) => {
  const bound = await createPriceBoundService(req.body as CreatePriceBoundInput, req.user!.userId)
  await writeAuditLog({
    tenantId: bound.tenantId,
    userId: req.user!.userId,
    action: 'CREATE',
    entity: 'PriceBoundPeriod',
    entityId: bound.id,
    newValue: bound,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, bound, 201, '価格の幅を登録しました')
})

/** DELETE /api/v1/pricing/bounds/:id?hotelId= */
export const deletePriceBound = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const deleted = await deletePriceBoundService(req.params.id, hotelId)
  await writeAuditLog({
    tenantId: deleted.tenantId,
    userId: req.user!.userId,
    action: 'DELETE',
    entity: 'PriceBoundPeriod',
    entityId: deleted.id,
    oldValue: deleted,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendDeleted(res)
})

/**
 * 日のAI分析: 日のタイプと推移・型の典型・同じタイプの日・その日の外部要因（2026-10）
 * GET /api/v1/pricing/day-insight?hotelId=&date=
 */
export const getDayInsight = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, date } = req.query as unknown as { hotelId: string; date: Date }
  sendSuccess(res, await getDayInsightService(hotelId, date))
})

/**
 * 日単位のシミュレーション: 優先モデル・料金ランクを変えたときの見込み（保存しない — 2026-10）
 * GET /api/v1/pricing/day-simulation?hotelId=&date=&rank=
 */
export const getDaySimulation = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, date, rank } = req.query as unknown as { hotelId: string; date: Date; rank?: number }
  sendSuccess(res, await getDaySimulationService(hotelId, date, rank))
})

export const listRankApprovals = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as { hotelId: string; year: number; month: number }
  sendSuccess(res, await withRateChecks(await getRankApprovals(hotelId, year, month)))
})
export const approveRankChanges = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await approveRanks(req.body as ApproveRanksRequest, req.user!.userId, { ipAddress: req.ip, userAgent: req.headers['user-agent'] }))
})
