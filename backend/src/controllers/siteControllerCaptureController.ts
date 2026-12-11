import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import { importSiteControllerCapture } from '../services/siteControllerCaptureService.js'
import type { SiteControllerCaptureInput } from '../lib/validators.js'

export const postSiteControllerCapture = asyncHandler(async (req, res) => {
  const result = await importSiteControllerCapture(req.body as SiteControllerCaptureInput)
  await writeAuditLog({ tenantId: req.integration!.tenantId, action: 'UPDATE', entity: 'SiteControllerCapture', entityId: result.runId,
    newValue: { ...result, hotelId: req.integration!.hotelId, integrationKeyId: req.integration!.keyId }, ipAddress: req.ip })
  sendSuccess(res, result)
})
