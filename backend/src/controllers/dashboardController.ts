import { dgapDailyRm } from '../services/dgapNightly.js'
import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess, sendCreated } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import { getBookingComparison as getBookingComparisonService } from '../services/bookingComparisonService.js'
import {
  getDashboardKpiService,
  getKpiComparisonService,
  getAlertsService,
  getAiSummaryService,
  updateAlertStatusService,
  createKpiSnapshotService,
} from '../services/dashboardService.js'
import { getInventoryService } from '../services/inventoryService.js'
import { getChannelGrowthService } from '../services/channelGrowth.js'
import type { UpdateAlertStatusInput, MonthTargetInput, InventoryQuery, ChannelGrowthQuery } from '../lib/validators.js'

/**
 * 月別KPI取得
 * GET /api/v1/dashboard/kpi?hotelId=&year=&month=
 */
export const getKpi = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as {
    hotelId: string
    year: number
    month: number
  }
  const result = await getDashboardKpiService(hotelId, year, month)
  sendSuccess(res, result)
})

/**
 * KPI比較（月初/日付比較）
 * GET /api/v1/dashboard/kpi/comparison?hotelId=&year=&month=&baseDate=
 */
export const getKpiComparison = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month, baseDate } = req.query as unknown as {
    hotelId: string
    year: number
    month: number
    baseDate?: Date
  }
  const result = await getKpiComparisonService(hotelId, year, month, baseDate)
  sendSuccess(res, result)
})

/**
 * 過去の予約日時点と現在の予約残高の比較
 * GET /api/v1/dashboard/bookings/comparison?hotelId=&year=&month=&baseDate=
 */
export const getBookingComparison = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month, baseDate } = req.query as unknown as {
    hotelId: string
    year: number
    month: number
    baseDate: Date
  }
  const result = await getBookingComparisonService(hotelId, year, month, baseDate)
  sendSuccess(res, result)
})

/**
 * アラート一覧
 * GET /api/v1/dashboard/alerts?hotelId=
 */
export const getAlerts = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, minLevel } = req.query as unknown as { hotelId: string; minLevel?: number }
  const result = await getAlertsService(hotelId, minLevel)
  sendSuccess(res, result)
})

/**
 * AIまとめ
 * GET /api/v1/dashboard/ai-summary?hotelId=&section=
 */
export const getAiSummary = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, section } = req.query as unknown as { hotelId: string; section?: string }
  const result = await getAiSummaryService(hotelId, section)
  sendSuccess(res, result)
})

/**
 * アラートの状態遷移（N-4・監査対象）
 * PATCH /api/v1/dashboard/alerts/:id
 * body: { hotelId, status: 'ACKNOWLEDGED' | 'RESOLVED' }
 */
export const patchAlertStatus = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, status } = req.body as UpdateAlertStatusInput
  const { before, after } = await updateAlertStatusService(req.params.id, hotelId, status)

  await writeAuditLog({
    tenantId: before.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'Alert',
    entityId: before.id,
    oldValue: { status: before.status, resolvedAt: before.resolvedAt },
    newValue: { status: after.status, resolvedAt: after.resolvedAt },
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })

  sendSuccess(res, after, 200, 'アラートの状態を更新しました')
})

/**
 * KPI スナップショット取得（MANAGER 以上・監査対象 — N-5 / F-DASH-04）
 * POST /api/v1/dashboard/kpi/snapshot
 * body: { hotelId, year, month }
 *
 * 同じ日に何度実行しても1行にまとまる（冪等）。
 */
export const postKpiSnapshot = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.body as MonthTargetInput
  const snapshot = await createKpiSnapshotService(hotelId, year, month)

  await writeAuditLog({
    tenantId: snapshot.tenantId,
    userId: req.user!.userId,
    action: 'CREATE',
    entity: 'KpiSnapshot',
    entityId: snapshot.id,
    newValue: snapshot,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })

  sendCreated(res, snapshot, 'KPIスナップショットを保存しました')
})

/**
 * 在庫表（F-DASH-08）
 * GET /api/v1/dashboard/inventory?hotelId=&start=&days=&compareDays=
 */
export const getInventory = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, start, days, compareDays } = req.query as unknown as InventoryQuery
  sendSuccess(res, await getInventoryService(hotelId, start, days, compareDays))
})

/**
 * 伸び率の高いサイト（予約明細の予約日で、直近 days 日とその前の days 日を比べる）
 * GET /api/v1/dashboard/channel-growth?hotelId=&days=7
 */
export const getChannelGrowth = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, days } = req.query as unknown as ChannelGrowthQuery
  sendSuccess(res, await getChannelGrowthService(hotelId, days))
})

export const getDgapDailyRm = asyncHandler(async (req, res) => {
  const { hotelId, recordedOn } = req.query as { hotelId: string; recordedOn: string }
  sendSuccess(res, await dgapDailyRm(hotelId, recordedOn))
})
