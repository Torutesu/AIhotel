import { scheduledOta } from '../services/facilityOps.js'
import { pendingOtaRefreshChannels } from '../services/otaPromotionService.js'
import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import {
  createIntegrationKeyService,
  listIntegrationKeysService,
  revokeIntegrationKeyService,
} from '../services/integrationKeyService.js'
import { recordIntegrationRunService, getIntegrationRunsService } from '../services/integrationRunService.js'
import type { CreateIntegrationKeyInput, IntegrationRunReportInput, IntegrationRunsQuery } from '../lib/validators.js'

/**
 * 連携キーの一覧（#141）
 * GET /api/v1/settings/integration-keys?hotelId=
 */
export const getIntegrationKeys = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId } = req.query as { hotelId: string }
  sendSuccess(res, await listIntegrationKeysService(hotelId))
})

/**
 * 連携キーの発行（#141）。鍵そのものはこの応答で1回だけ返す
 * POST /api/v1/settings/integration-keys
 */
export const createIntegrationKey = asyncHandler(async (req: Request, res: Response) => {
  const input = req.body as CreateIntegrationKeyInput
  const { tenantId, key, summary } = await createIntegrationKeyService(input, req.user!.userId)
  // 鍵そのものは監査ログに残さない（見分けるための先頭部分だけ）
  await writeAuditLog({
    tenantId,
    userId: req.user!.userId,
    action: 'CREATE',
    entity: 'IntegrationKey',
    entityId: summary.id,
    newValue: { hotelId: summary.hotelId, name: summary.name, keyPrefix: summary.keyPrefix, expiresAt: summary.expiresAt },
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, { ...summary, key }, 201, '連携キーを発行しました。この画面を閉じると、鍵は二度と表示されません')
})

/**
 * 連携キーの失効（#141）。失効した鍵はすぐに使えなくなる
 * DELETE /api/v1/settings/integration-keys/:id?hotelId=
 */
export const revokeIntegrationKey = asyncHandler(async (req: Request, res: Response) => {
  const { id } = req.params as { id: string }
  const { hotelId } = req.query as { hotelId: string }
  const { tenantId, summary } = await revokeIntegrationKeyService(id, hotelId)
  await writeAuditLog({
    tenantId,
    userId: req.user!.userId,
    action: 'DELETE',
    entity: 'IntegrationKey',
    entityId: summary.id,
    oldValue: { hotelId: summary.hotelId, name: summary.name, keyPrefix: summary.keyPrefix },
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, summary, 200, '連携キーを失効させました')
})

/**
 * 鍵の確認（#141）。現地のテストで、鍵と回線が通るかだけを確かめる
 * GET /api/v1/integrations/status
 */
export const getIntegrationStatus = asyncHandler(async (req: Request, res: Response) => {
  const principal = req.integration!
  sendSuccess(res, {
    hotelId: principal.hotelId,
    hotelName: principal.hotelName,
    serverTime: new Date().toISOString(),
    // 画面の「更新」ボタンで取り直しを頼まれている OTA（取り込みが済むと消える）
    otaRefreshRequests: await pendingOtaRefreshChannels(principal.hotelId),
    otaScheduledChannels: await scheduledOta(principal, new Date()),
  })
})

/**
 * 取得 PC からの実行の報告（#141・#144）。失敗・中断なら、その日の最初の1回だけアラートと通知
 * POST /api/v1/integrations/runs
 */
export const reportIntegrationRun = asyncHandler(async (req: Request, res: Response) => {
  const principal = req.integration!
  const input = req.body as IntegrationRunReportInput
  const result = await recordIntegrationRunService({
    tenantId: principal.tenantId,
    hotelId: principal.hotelId,
    integrationKeyId: principal.keyId,
    kind: input.monitor === 'DGAP_LOGON' ? 'dgap-logon' : 'agent-report',
    status: input.status,
    message: input.message ?? null,
    startedAt: input.startedAt ? new Date(input.startedAt) : null,
    finishedAt: input.finishedAt ? new Date(input.finishedAt) : null,
    clientIp: req.ip ?? null,
  })
  sendSuccess(res, { id: result.id, alertCreated: result.alertCreated, alertsResolved: result.failedResolved }, 201, '実行の報告を受け付けました')
})

/**
 * 受信の記録（#141・#144）。最後に届いた日時と、新しい順の記録
 * GET /api/v1/settings/integration-runs?hotelId=&limit=
 */
export const getIntegrationRuns = asyncHandler(async (req: Request, res: Response) => {
  const { hotelId, limit } = req.query as unknown as IntegrationRunsQuery
  sendSuccess(res, await getIntegrationRunsService(hotelId, limit))
})
