import { config } from '../lib/config.js'
import type { Request, Response, NextFunction } from 'express'
import { ApiError } from './errorHandler.js'
import { resolveIntegrationKeyService } from '../services/integrationKeyService.js'
import { IP_NOT_ALLOWED_MESSAGE } from '../lib/ipAllowlist.js'

/** 連携キーで認証されたリクエストの主体（#141）。人のユーザー（req.user）とは別に持つ */
export interface IntegrationPrincipal {
  keyId: string
  tenantId: string
  hotelId: string
  hotelName: string
}

declare global {
  namespace Express {
    interface Request {
      integration?: IntegrationPrincipal
    }
  }
}

/**
 * 連携キーの認証（#141 — 受け口の最小版）。/api/v1/integrations/* だけに使う。
 *
 * `Authorization: Bearer rsk_...` を受け、鍵が有効なら req.integration に鍵のホテルを入れる。
 * 人のアクセストークン（JWT）はここでは通さない（受け口は機械専用、人は /api/v1/imports を使う）。
 */
export async function authenticateIntegrationKey(req: Request, _res: Response, next: NextFunction) {
  try {
    const header = req.headers.authorization
    if (!header) throw new ApiError(401, '連携キーが必要です')
    const parts = header.split(' ')
    if (parts.length !== 2 || parts[0] !== 'Bearer') throw new ApiError(401, '無効な認証形式です')

    const result = await resolveIntegrationKeyService(parts[1], req.ip)
    if (!result.ok) {
      if (result.reason === 'ip_blocked') throw new ApiError(403, IP_NOT_ALLOWED_MESSAGE)
      throw new ApiError(401, '連携キーが無効です（失効・期限切れ・誤りのいずれか）')
    }

    const binding = config.TL_OBSERVATION_BINDINGS.find(b => b.hotelId === result.hotelId)
    if (binding) {
      const allowed = (req.method === 'GET' && req.path === '/status') ||
        (req.method === 'POST' && ['/imports/site-controller-rates', '/runs'].includes(req.path)) ||
        (binding.allowReservationSnapshots === true && req.method === 'POST' &&
          ['/imports/reservation-snapshots', '/imports/reservation-snapshots/commit'].includes(req.path))
      if (!allowed || binding.tenantId !== result.tenantId || binding.facilityName !== result.hotelName) {
        throw new ApiError(403, 'TL専用の接続先と施設設定を確認してください')
      }
    }
    req.integration = {
      keyId: result.keyId,
      tenantId: result.tenantId,
      hotelId: result.hotelId,
      hotelName: result.hotelName,
    }
    next()
  } catch (error) {
    next(error)
  }
}

/**
 * 本文の hotelId を鍵のホテルに固定する（validate より前に置く）。
 * 省略されていれば鍵のホテルを入れ、別のホテルが書かれていれば 403 にする。
 * 取り込みの入力スキーマ（hotelId を必須にしている）を、人の取り込みと共通で使うため
 */
export function bindHotelFromIntegrationKey(req: Request, _res: Response, next: NextFunction) {
  if (!req.integration) return next(new ApiError(401, '連携キーが必要です'))
  const body: unknown = req.body
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return next(new ApiError(400, '本文は JSON のオブジェクトで送ってください'))
  }
  const record = body as Record<string, unknown>
  if (record.hotelId === undefined || record.hotelId === null) {
    record.hotelId = req.integration.hotelId
  } else if (record.hotelId !== req.integration.hotelId) {
    return next(new ApiError(403, 'この連携キーでは、このホテルに取り込めません'))
  }
  next()
}
