import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import { importSiteControllerCapture } from '../services/siteControllerCaptureService.js'
import type { SiteControllerCaptureInput } from '../lib/validators.js'

export const postSiteControllerCapture = asyncHandler(async (req, res) => {
  const result = await importSiteControllerCapture(req.body as SiteControllerCaptureInput)
  if ('dryRun' in result) {
    sendSuccess(res, result, 200, '照合完了（試行・料金履歴の保存なし）')
    return
  }
  await writeAuditLog({ tenantId: req.integration!.tenantId, action: 'UPDATE', entity: 'SiteControllerCapture', entityId: result.runId,
    newValue: { ...result, hotelId: req.integration!.hotelId, integrationKeyId: req.integration!.keyId }, ipAddress: req.ip })
  const input = req.body as SiteControllerCaptureInput
  const action = result.duplicate ? '再送（保存済み）' : '保存完了'
  sendSuccess(res, result, 200, `${action}　${input.stayFrom}〜${input.stayTo}　受信ID ${result.receiptId}`)
})
