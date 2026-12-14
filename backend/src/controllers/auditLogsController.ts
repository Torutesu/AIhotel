import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import { listAuditLogsService, listPlatformAuditLogsService } from '../services/auditService.js'
import type { AuditLogQuery, PlatformAuditLogQuery } from '../lib/validators.js'

/**
 * 監査ログの閲覧（ADMIN 以上 — #89）
 * GET /api/v1/audit-logs?hotelId=&from=&to=&action=&cursor=&limit=
 */
export const getAuditLogs = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await listAuditLogsService(req.query as unknown as AuditLogQuery))
})

/**
 * 運営だけが見る監査ログ（R-3-10）
 * GET /api/v1/platform/audit-logs?tenantId=&from=&to=&action=&cursor=&limit=
 * tenantId を省略するとテナントに属さない記録だけを返す
 */
export const getPlatformAuditLogs = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await listPlatformAuditLogsService(req.query as unknown as PlatformAuditLogQuery))
})
