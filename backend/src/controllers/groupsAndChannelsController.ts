import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendCreated, sendDeleted, sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import {
  createGroupBookingService,
  deleteGroupBookingService,
  importGroupBookingsService,
  listGroupBookingsService,
  updateGroupBookingService,
} from '../services/groupBookingService.js'
import {
  createSalesChannelService,
  deleteSalesChannelService,
  listSalesChannelsService,
  updateSalesChannelService,
} from '../services/salesChannelService.js'
import type { GroupBookingsQuery, ImportGroupBookingsInput } from '../lib/validators.js'

// 団体（P1-4）と販売チャネルのマスタ（P1-5）。変更は MANAGER 以上・監査対象

type Audit = { tenantId: string; action: 'CREATE' | 'UPDATE' | 'DELETE'; entity: string; entityId: string; oldValue?: unknown; newValue?: unknown }
const audit = (req: Request, a: Audit) =>
  writeAuditLog({ ...a, userId: req.user?.userId ?? null, ipAddress: req.ip, userAgent: req.headers['user-agent'] })

/** GET /api/v1/settings/groups?hotelId=&from=&to= */
export const getGroups = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await listGroupBookingsService(req.query as unknown as GroupBookingsQuery))
})

export const createGroup = asyncHandler(async (req: Request, res: Response) => {
  const created = await createGroupBookingService(req.body)
  await audit(req, { tenantId: created.tenantId, action: 'CREATE', entity: 'GroupBooking', entityId: created.id, newValue: created })
  sendCreated(res, created)
})

export const updateGroup = asyncHandler(async (req: Request, res: Response) => {
  const { before, after } = await updateGroupBookingService(req.params.id, req.body)
  await audit(req, { tenantId: before.tenantId, action: 'UPDATE', entity: 'GroupBooking', entityId: req.params.id, oldValue: before, newValue: after })
  sendSuccess(res, after, 200, '団体を更新しました')
})

export const deleteGroup = asyncHandler(async (req: Request, res: Response) => {
  const deleted = await deleteGroupBookingService(req.params.id, (req.query as unknown as { hotelId: string }).hotelId)
  await audit(req, { tenantId: deleted.tenantId, action: 'DELETE', entity: 'GroupBooking', entityId: req.params.id, oldValue: deleted })
  sendDeleted(res)
})

/** POST /api/v1/integrations/imports/groups — 取得 PC から PMS の団体を取り込む */
export const importGroups = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as ImportGroupBookingsInput
  const { tenantId, ...result } = await importGroupBookingsService(input)
  if (!result.dryRun) {
    await audit(req, {
      tenantId,
      action: 'UPDATE',
      entity: 'GroupBooking',
      entityId: input.hotelId,
      newValue: { import: 'groups', ...result, via: 'integration-key', integrationKeyId: req.integration?.keyId },
    })
  }
  const verb = result.dryRun ? '確認しました' : '取り込みました'
  sendSuccess(res, result, 200, `団体 ${result.total}件を${verb}（新規 ${result.created} / 更新 ${result.updated}）`)
})

/** GET /api/v1/settings/sales-channels?hotelId= */
export const getSalesChannels = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await listSalesChannelsService((req.query as unknown as { hotelId: string }).hotelId))
})

export const createSalesChannel = asyncHandler(async (req: Request, res: Response) => {
  const created = await createSalesChannelService(req.body)
  await audit(req, { tenantId: created.tenantId, action: 'CREATE', entity: 'SalesChannel', entityId: created.id, newValue: created })
  sendCreated(res, created)
})

export const updateSalesChannel = asyncHandler(async (req: Request, res: Response) => {
  const { before, after } = await updateSalesChannelService(req.params.id, req.body)
  await audit(req, { tenantId: before.tenantId, action: 'UPDATE', entity: 'SalesChannel', entityId: req.params.id, oldValue: before, newValue: after })
  sendSuccess(res, after, 200, '販売チャネルを更新しました')
})

export const deleteSalesChannel = asyncHandler(async (req: Request, res: Response) => {
  const deleted = await deleteSalesChannelService(req.params.id, (req.query as unknown as { hotelId: string }).hotelId)
  await audit(req, { tenantId: deleted.tenantId, action: 'DELETE', entity: 'SalesChannel', entityId: req.params.id, oldValue: deleted })
  sendDeleted(res)
})
