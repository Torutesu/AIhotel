import type { Request, Response } from 'express'
import { asyncHandler } from '../middlewares/errorHandler.js'
import { sendSuccess } from '../utils/response.js'
import { writeAuditLog } from '../services/auditService.js'
import {
  disableMfaService,
  enableMfaService,
  getMfaStatusService,
  regenerateRecoveryCodesService,
  resetUserMfaService,
  startMfaSetupService,
} from '../services/mfaService.js'
import type { MfaCodeInput, MfaDisableInput, MfaEnableInput } from '../lib/validators.js'

// 多要素認証（21-3・23-2）。本人の設定は /api/v1/auth/mfa/*、管理者のリセットは /api/v1/users/:id/reset-mfa

async function auditSelf(req: Request, action: 'MFA_ENABLED' | 'MFA_DISABLED' | 'MFA_RECOVERY_CODES_REGENERATED') {
  await writeAuditLog({
    tenantId: req.user!.tenantId,
    userId: req.user!.userId,
    action,
    entity: 'User',
    entityId: req.user!.userId,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
}

/** GET /api/v1/auth/mfa */
export const getMfaStatus = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await getMfaStatusService(req.user!.userId))
})

/** POST /api/v1/auth/mfa/setup — QR コード（otpauth URI）と、手で入れる鍵 */
export const startMfaSetup = asyncHandler(async (req: Request, res: Response) => {
  sendSuccess(res, await startMfaSetupService(req.user!.userId))
})

/** POST /api/v1/auth/mfa/enable — パスワードとコードを確かめて有効にする。回復コードはこの応答で1回だけ返す */
export const enableMfa = asyncHandler(async (req: Request, res: Response) => {
  const { password, code } = req.body as MfaEnableInput
  const result = await enableMfaService(req.user!.userId, password, code, { ipAddress: req.ip, userAgent: req.headers['user-agent'] })
  await auditSelf(req, 'MFA_ENABLED')
  sendSuccess(res, result, 200, '多要素認証を有効にしました')
})

/** POST /api/v1/auth/mfa/disable — パスワードとコードで無効にする */
export const disableMfa = asyncHandler(async (req: Request, res: Response) => {
  const { password, code } = req.body as MfaDisableInput
  await disableMfaService(req.user!.userId, password, code, { ipAddress: req.ip, userAgent: req.headers['user-agent'] })
  await auditSelf(req, 'MFA_DISABLED')
  sendSuccess(res, null, 200, '多要素認証を無効にしました')
})

/** POST /api/v1/auth/mfa/recovery-codes — 回復コードを作り直す */
export const regenerateRecoveryCodes = asyncHandler(async (req: Request, res: Response) => {
  const { code } = req.body as MfaCodeInput
  const result = await regenerateRecoveryCodesService(req.user!.userId, code, { ipAddress: req.ip, userAgent: req.headers['user-agent'] })
  await auditSelf(req, 'MFA_RECOVERY_CODES_REGENERATED')
  sendSuccess(res, result, 200, '回復コードを作り直しました')
})

/** POST /api/v1/users/:id/reset-mfa — 管理者が利用者の多要素認証を外す（端末をなくしたとき） */
export const resetUserMfa = asyncHandler(async (req: Request, res: Response) => {
  const actor = req.user!
  const target = await resetUserMfaService(req.params.id, {
    userId: actor.userId,
    tenantId: actor.tenantId,
    role: actor.role,
    hotelId: actor.hotelId,
  })
  await writeAuditLog({
    tenantId: target.tenantId,
    userId: actor.userId,
    action: 'MFA_RESET',
    entity: 'User',
    entityId: req.params.id,
    newValue: { email: target.email },
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  })
  sendSuccess(res, null, 200, '多要素認証を外しました。本人に、次のログイン後に設定し直すよう伝えてください')
})
