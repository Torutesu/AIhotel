import type { Request, Response } from 'express'
import { getCompetitorFetchStatusService } from '../services/competitorRates/statusService.js'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess, sendCreated, sendDeleted } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import {
  getPriceRanksService,
  createPriceRankService,
  updatePriceRankService,
  deletePriceRankService,
  updateHotelSettingsService,
  getMonthlyBudgetsService,
  upsertMonthlyBudgetsService,
  getCompetitorsService,
  createCompetitorService,
  updateCompetitorService,
  deleteCompetitorService,
  getRoomTypesService,
  createRoomTypeService,
  updateRoomTypeService,
  deleteRoomTypeService,
} from '../services/settingsService.js'
import type { UpsertBudgetsInput, UpsertDailyBudgetsInput } from '../lib/validators.js'
import { getDailyBudgetsService, upsertDailyBudgetsService } from '../services/dailyBudgetService.js'

/**
 * 料金ランク一覧
 * GET /api/v1/settings/price-ranks?hotelId=
 */
export const getPriceRanks = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const result = await getPriceRanksService(hotelId)
  sendSuccess(res, result)
})

/**
 * 料金ランク作成（MANAGER 以上・監査対象）
 * POST /api/v1/settings/price-ranks
 */
export const createPriceRank = asyncHandler(async (req: Request, res: Response) => {
  const rank = await createPriceRankService(req.body)
  await writeAuditLog({
    tenantId: rank.tenantId,
    userId: req.user!.userId,
    action: 'CREATE',
    entity: 'PriceRank',
    entityId: rank.id,
    newValue: req.body,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendCreated(res, rank)
})

/**
 * 料金ランク更新（MANAGER 以上・監査対象）
 * PUT /api/v1/settings/price-ranks/:id?hotelId=
 */
export const updatePriceRank = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const { before, after } = await updatePriceRankService(req.params.id, hotelId, req.body)
  await writeAuditLog({
    tenantId: before.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'PriceRank',
    entityId: req.params.id,
    oldValue: before,
    newValue: req.body,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, after, 200, '料金ランクを更新しました')
})

/**
 * 料金ランク削除（MANAGER 以上・監査対象）
 * DELETE /api/v1/settings/price-ranks/:id?hotelId=
 */
export const deletePriceRank = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const deleted = await deletePriceRankService(req.params.id, hotelId)
  await writeAuditLog({
    tenantId: deleted.tenantId,
    userId: req.user!.userId,
    action: 'DELETE',
    entity: 'PriceRank',
    entityId: req.params.id,
    oldValue: deleted,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendDeleted(res)
})

/**
 * ホテル設定更新（MANAGER 以上・監査対象 — F-SET-01）
 * PUT /api/v1/settings/hotel/:id
 */
export const updateHotelSettings = asyncHandler(async (req: Request, res: Response) => {
  const { before, after } = await updateHotelSettingsService(req.params.id, req.body)
  await writeAuditLog({
    tenantId: before.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'Hotel',
    entityId: after.id,
    oldValue: before,
    newValue: req.body,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, after, 200, 'ホテル設定を更新しました')
})

/**
 * 月次予算の取得（N-1 / F-SET-04）
 * GET /api/v1/settings/budgets?hotelId=&year=
 * 1〜12月ぶんを必ず返す（未登録の月は budget: null）
 */
export const getBudgets = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year } = req.query as unknown as { hotelId: string; year: number }
  const result = await getMonthlyBudgetsService(hotelId, year)
  sendSuccess(res, result)
})

/**
 * 月次予算の年単位一括更新（MANAGER 以上・監査対象 — N-1 / F-SET-04）
 * PUT /api/v1/settings/budgets
 */
export const putBudgets = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as UpsertBudgetsInput
  const { tenantId, before, after } = await upsertMonthlyBudgetsService(input)
  await writeAuditLog({
    tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'MonthlyBudget',
    entityId: `${input.hotelId}:${input.year}`,
    oldValue: before,
    newValue: after,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, after, 200, '予算を更新しました')
})

/** GET /api/v1/settings/daily-budgets?hotelId=&year=&month= — 日別の予算（D-13） */
export const getDailyBudgets = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, year, month } = req.query as unknown as { hotelId: string; year: number; month: number }
  sendSuccess(res, await getDailyBudgetsService(hotelId, year, month))
})

/** PUT /api/v1/settings/daily-budgets — 日別の予算の登録・解除（D-13） */
export const putDailyBudgets = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as UpsertDailyBudgetsInput
  const { tenantId, before, result } = await upsertDailyBudgetsService(input)
  await writeAuditLog({
    tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'DailyBudget',
    entityId: input.hotelId,
    oldValue: before,
    newValue: input.days.map((d) => ({ ...d, date: d.date.toISOString().slice(0, 10) })),
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, result, 200, '日別の予算を更新しました')
})

/**
 * 競合ホテル一覧（N-2 / F-SET-03）
 * GET /api/v1/settings/competitors?hotelId=
 */
export const getCompetitors = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  res.vary('X-Revest-Include-Paused')
  const result = await getCompetitorsService(hotelId, req.get('X-Revest-Include-Paused') === '1')
  sendSuccess(res, result)
})

/**
 * 競合価格の取得状況（#9 段階C）
 * GET /api/v1/settings/competitors/fetch-status?hotelId=
 */
export const getCompetitorFetchStatus = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  sendSuccess(res, await getCompetitorFetchStatusService(hotelId))
})

/**
 * 競合ホテル作成（MANAGER 以上・監査対象 — N-2）
 * POST /api/v1/settings/competitors
 */
export const createCompetitor = asyncHandler(async (req: Request, res: Response) => {
  const competitor = await createCompetitorService(req.body)
  await writeAuditLog({
    tenantId: competitor.tenantId,
    userId: req.user!.userId,
    action: 'CREATE',
    entity: 'Competitor',
    entityId: competitor.id,
    newValue: competitor,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendCreated(res, competitor)
})

/**
 * 競合ホテル更新（MANAGER 以上・監査対象 — N-2）
 * PUT /api/v1/settings/competitors/:id?hotelId=
 */
export const updateCompetitor = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const { before, after } = await updateCompetitorService(req.params.id, hotelId, req.body)
  await writeAuditLog({
    tenantId: before.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'Competitor',
    entityId: req.params.id,
    oldValue: before,
    newValue: req.body,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, after, 200, '競合ホテルを更新しました')
})

/**
 * 競合ホテル削除（論理削除・MANAGER 以上・監査対象 — N-2）
 * DELETE /api/v1/settings/competitors/:id?hotelId=
 */
export const deleteCompetitor = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const deleted = await deleteCompetitorService(req.params.id, hotelId)
  await writeAuditLog({
    tenantId: deleted.tenantId,
    userId: req.user!.userId,
    action: 'DELETE',
    entity: 'Competitor',
    entityId: req.params.id,
    oldValue: deleted,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendDeleted(res)
})

/**
 * 部屋タイプ一覧（#81）
 * GET /api/v1/settings/room-types?hotelId=
 */
export const getRoomTypes = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  sendSuccess(res, await getRoomTypesService(hotelId))
})

/**
 * 部屋タイプ作成（MANAGER 以上・監査対象 — #81）
 * POST /api/v1/settings/room-types
 */
export const createRoomType = asyncHandler(async (req: Request, res: Response) => {
  const roomType = await createRoomTypeService(req.body)
  await writeAuditLog({
    tenantId: roomType.tenantId,
    userId: req.user!.userId,
    action: 'CREATE',
    entity: 'RoomType',
    entityId: roomType.id,
    newValue: roomType,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendCreated(res, roomType)
})

/**
 * 部屋タイプ更新（MANAGER 以上・監査対象 — #81）
 * PUT /api/v1/settings/room-types/:id?hotelId=
 */
export const updateRoomType = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const { before, after } = await updateRoomTypeService(req.params.id, hotelId, req.body)
  await writeAuditLog({
    tenantId: before.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'RoomType',
    entityId: req.params.id,
    oldValue: before,
    newValue: req.body,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, after, 200, '部屋タイプを更新しました')
})

/**
 * 部屋タイプ削除（論理削除・MANAGER 以上・監査対象 — #81）
 * DELETE /api/v1/settings/room-types/:id?hotelId=
 */
export const deleteRoomType = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const deleted = await deleteRoomTypeService(req.params.id, hotelId)
  await writeAuditLog({
    tenantId: deleted.tenantId,
    userId: req.user!.userId,
    action: 'DELETE',
    entity: 'RoomType',
    entityId: req.params.id,
    oldValue: deleted,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendDeleted(res)
})
