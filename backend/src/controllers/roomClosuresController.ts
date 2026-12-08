import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendCreated, sendDeleted, sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import {
  createRoomClosureService,
  deleteRoomClosureService,
  importRoomClosuresService,
  listRoomClosuresService,
  updateRoomClosureService,
} from '../services/roomClosureService.js'
import type { ImportRoomClosuresInput, RoomClosuresQuery } from '../lib/validators.js'

// 販売停止（故障・改装・休館 — はいむるぶし導入計画 P1-3）

/** GET /api/v1/settings/room-closures?hotelId=&from=&to= */
export const getRoomClosures = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await listRoomClosuresService(req.query as unknown as RoomClosuresQuery))
})

/** POST /api/v1/settings/room-closures（MANAGER 以上・監査対象） */
export const createRoomClosure = asyncHandler(async (req: Request, res: Response) => {
  const created = await createRoomClosureService(req.body)
  await writeAuditLog({
    tenantId: created.tenantId,
    userId: req.user!.userId,
    action: 'CREATE',
    entity: 'RoomClosure',
    entityId: created.id,
    newValue: created,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendCreated(res, created)
})

/** PUT /api/v1/settings/room-closures/:id（MANAGER 以上・監査対象） */
export const updateRoomClosure = asyncHandler(async (req: Request, res: Response) => {
  const { before, after } = await updateRoomClosureService(req.params.id, req.body)
  await writeAuditLog({
    tenantId: before.tenantId,
    userId: req.user!.userId,
    action: 'UPDATE',
    entity: 'RoomClosure',
    entityId: req.params.id,
    oldValue: before,
    newValue: after,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, after, 200, '販売停止を更新しました')
})

/** DELETE /api/v1/settings/room-closures/:id?hotelId=（MANAGER 以上・監査対象） */
export const deleteRoomClosure = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as unknown as { hotelId: string }
  const deleted = await deleteRoomClosureService(req.params.id, hotelId)
  await writeAuditLog({
    tenantId: deleted.tenantId,
    userId: req.user!.userId,
    action: 'DELETE',
    entity: 'RoomClosure',
    entityId: req.params.id,
    oldValue: deleted,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendDeleted(res)
})

/** POST /api/v1/integrations/imports/room-closures — 取得 PC から PMS の故障部屋を取り込む（監査対象） */
export const importRoomClosures = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as ImportRoomClosuresInput
  const { tenantId, rows, ...result } = await importRoomClosuresService(input)
  if (!result.dryRun) {
    await writeAuditLog({
      tenantId,
      userId: req.user?.userId ?? null,
      action: 'UPDATE',
      entity: 'RoomClosure',
      entityId: input.hotelId,
      newValue: { import: 'room-closures', ...result, via: 'integration-key', integrationKeyId: req.integration?.keyId },
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    })
  }
  const verb = result.dryRun ? '確認しました' : '取り込みました'
  sendSuccess(res, { ...result, rows: rows.length }, 200, `販売停止 ${rows.length}件を${verb}（新規 ${result.created} / 更新 ${result.updated} / 解除 ${result.removed}）`)
})
