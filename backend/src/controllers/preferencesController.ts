import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import {
  getAnalysisPreferenceService,
  getPreferencesService,
  updateAnalysisPreferenceService,
  updatePreferencesService,
} from '../services/preferencesService.js'
import type { UpdateAnalysisPreferenceInput, UpdatePreferencesInput } from '../lib/validators.js'

/**
 * 自分の画面表示設定を取得（#51-2）
 * GET /api/v1/preferences?hotelId=
 */
export const getPreferences = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const preferences = await getPreferencesService(req.user!.userId, hotelId)
  sendSuccess(res, preferences)
})

/**
 * 自分の画面表示設定を保存（#51-2）
 * PUT /api/v1/preferences
 *
 * 対象は常に「リクエストした本人の設定」。userId はトークンから取り、body では受け取らない。
 */
export const updatePreferences = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as UpdatePreferencesInput
  const preferences = await updatePreferencesService(req.user!.userId, input)

  await writeAuditLog({
    tenantId: req.user!.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'UserPreference',
    entityId: `${req.user!.userId}:${input.hotelId}`,
    newValue: preferences.dashboard,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })

  sendSuccess(res, preferences, 200, '表示設定を保存しました')
})

/** GET /api/v1/preferences/analysis?hotelId= — セグメント別クロス分析の設定（本人の分） */
export const getAnalysisPreference = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  sendSuccess(res, await getAnalysisPreferenceService(req.user!.userId, hotelId))
})

/** PUT /api/v1/preferences/analysis — セグメント別クロス分析の設定を保存（本人の分。監査対象） */
export const updateAnalysisPreference = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as UpdateAnalysisPreferenceInput
  const saved = await updateAnalysisPreferenceService(req.user!.userId, input)
  await writeAuditLog({
    tenantId: req.user!.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'UserPreference',
    entityId: `${req.user!.userId}:${input.hotelId}:analysis`,
    newValue: saved.analysis,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, saved, 200, '分析の設定を保存しました')
})
