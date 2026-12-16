import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import { listAuditLogsService, recordPlatformTenantAccess } from '../services/auditService.js'
import { listPlatformAuditLogsService } from '../services/platformAuditService.js'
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
  const query = req.query as unknown as PlatformAuditLogQuery
  const data = await listPlatformAuditLogsService(query)
  if (req.user) {
    await recordPlatformTenantAccess({
      userId: req.user.userId,
      tenantId: query.tenantId ?? null,
      method: req.method,
      path: req.originalUrl,
      scope: 'audit-logs',
      ipAddress: req.ip,
      userAgent: req.headers['user-agent'],
    })
  }
  sendSuccess(res, data)
})
