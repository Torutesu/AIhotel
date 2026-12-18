import { recordIntegrationRunService } from '../services/integrationRunService.js'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import { stageReservationCapture, commitReservationCapture } from '../services/reservationCaptureService.js'
import type { ReservationCaptureChunkInput, ReservationCaptureCommitInput } from '../lib/validators.js'

export const stageCapture = asyncHandler(async (req, res) => {
  sendSuccess(res, await stageReservationCapture(req.body as ReservationCaptureChunkInput))
})
export const commitCapture = asyncHandler(async (req, res) => {
  const result = await commitReservationCapture(req.body as ReservationCaptureCommitInput)
  await writeAuditLog({ tenantId: req.integration!.tenantId, action: 'UPDATE', entity: 'ReservationCapture', entityId: result.runId,
    newValue: { ...result, hotelId: req.integration!.hotelId, integrationKeyId: req.integration!.keyId }, ipAddress: req.ip })
  if (result.status === 'APPLIED' && !result.duplicate) {
    await recordIntegrationRunService({ tenantId: req.integration!.tenantId, hotelId: req.integration!.hotelId,
      integrationKeyId: req.integration!.keyId, kind: 'reservations', status: 'SUCCEEDED', message: '全分割の受信と予約履歴・最新値の保存が完了しました' })
  }
  sendSuccess(res, result)
})
