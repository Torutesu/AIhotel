import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendCreated, sendDeleted, sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import {
  createOtaPromotionService,
  deleteOtaAccountService,
  deleteOtaPromotionService,
  importOtaPromotionsService,
  listOtaAccountsService,
  listOtaPromotionsService,
  requestOtaRefreshService,
  updateOtaPromotionService,
  upsertOtaAccountService,
} from '../services/otaPromotionService.js'
import type { ImportOtaPromotionsInput, OtaPromotionsQuery } from '../lib/validators.js'

// OTA 販促（c分析06）と OTA のアカウント（取得元）。変更は MANAGER 以上・監査対象

type Audit = { tenantId: string; action: 'CREATE' | 'UPDATE' | 'DELETE'; entity: string; entityId: string; oldValue?: unknown; newValue?: unknown }
const audit = (req: Request, a: Audit) =>
  writeAuditLog({ ...a, userId: req.user?.userId ?? null, ipAddress: req.ip, userAgent: req.headers['user-agent'] })
const hotelIdOf = (req: Request) => (req.query as unknown as { hotelId: string }).hotelId

/** GET /api/v1/settings/ota-promotions?hotelId=&from= */
export const getOtaPromotions = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await listOtaPromotionsService(req.query as unknown as OtaPromotionsQuery))
})

export const createOtaPromotion = asyncHandler(async (req: Request, res: Response) => {
  const created = await createOtaPromotionService(req.body)
  await audit(req, { tenantId: created.tenantId, action: 'CREATE', entity: 'Campaign', entityId: created.id, newValue: created })
  sendCreated(res, created)
})

export const updateOtaPromotion = asyncHandler(async (req: Request, res: Response) => {
  const { before, after } = await updateOtaPromotionService(req.params.id, req.body)
  await audit(req, { tenantId: before.tenantId, action: 'UPDATE', entity: 'Campaign', entityId: req.params.id, oldValue: before, newValue: after })
  sendSuccess(res, after, 200, '販促を更新しました')
})

export const deleteOtaPromotion = asyncHandler(async (req: Request, res: Response) => {
  const deleted = await deleteOtaPromotionService(req.params.id, hotelIdOf(req))
  await audit(req, { tenantId: deleted.tenantId, action: 'DELETE', entity: 'Campaign', entityId: req.params.id, oldValue: deleted })
  sendDeleted(res)
})

/** GET /api/v1/settings/ota-accounts?hotelId= */
export const getOtaAccounts = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await listOtaAccountsService(hotelIdOf(req)))
})

/** PUT /api/v1/settings/ota-accounts — チャネルごとに登録・更新 */
export const upsertOtaAccount = asyncHandler(async (req: Request, res: Response) => {
  const { created, before, after } = await upsertOtaAccountService(req.body)
  await audit(req, {
    tenantId: after.tenantId,
    action: created ? 'CREATE' : 'UPDATE',
    entity: 'OtaAccount',
    entityId: after.id,
    oldValue: before ?? undefined,
    newValue: after,
  })
  sendSuccess(res, after, created ? 201 : 200, created ? 'OTA アカウントを登録しました' : 'OTA アカウントを更新しました')
})

export const deleteOtaAccount = asyncHandler(async (req: Request, res: Response) => {
  const deleted = await deleteOtaAccountService(req.params.id, hotelIdOf(req))
  await audit(req, { tenantId: deleted.tenantId, action: 'DELETE', entity: 'OtaAccount', entityId: req.params.id, oldValue: deleted })
  sendDeleted(res)
})

/** POST /api/v1/settings/ota-accounts/:id/refresh — 取得 PC に取り直しを頼む */
export const requestOtaRefresh = asyncHandler(async (req: Request, res: Response) => {
  const after = await requestOtaRefreshService(req.params.id, hotelIdOf(req))
  await audit(req, {
    tenantId: after.tenantId,
    action: 'UPDATE',
    entity: 'OtaAccount',
    entityId: after.id,
    newValue: { refreshRequestedAt: after.refreshRequestedAt },
  })
  sendSuccess(res, after, 200, `${after.channel}の取り直しを依頼しました。取得 PC が次に確認したときに取得します`)
})

/** POST /api/v1/integrations/imports/ota-promotions — 取得 PC から OTA 販促を取り込む */
export const importOtaPromotions = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as ImportOtaPromotionsInput
  const { tenantId, ...result } = await importOtaPromotionsService(input)
  if (!result.dryRun) {
    await audit(req, {
      tenantId,
      action: 'UPDATE',
      entity: 'Campaign',
      entityId: input.hotelId,
      newValue: { import: 'ota-promotions', ...result, via: 'integration-key', integrationKeyId: req.integration?.keyId },
    })
  }
  const verb = result.dryRun ? '確認しました' : '取り込みました'
  const failed = result.failedChannels.length > 0 ? `。取得に失敗した OTA: ${result.failedChannels.join('、')}` : ''
  sendSuccess(res, result, 200, `OTA 販促 ${result.total}件を${verb}（新規 ${result.created} / 更新 ${result.updated}）${failed}`)
})
