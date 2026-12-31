import type { Request, Response, NextFunction } from 'express'
import { recordIntegrationRunService, type RecordedKind } from '../services/integrationRunService.js'
import { logger } from '../utils/logger.js'

/** 応答の本文から、記録に残す要約を作る（本文の値は入れない。メッセージとエラーの文言だけ） */
export function summarizeResponseBody(body: unknown): string | null {
  if (!body || typeof body !== 'object') return null
  const b = body as { message?: unknown; error?: unknown; errors?: unknown }
  if (typeof b.message === 'string') return b.message
  const parts: string[] = []
  if (typeof b.error === 'string') parts.push(b.error)
  if (Array.isArray(b.errors)) {
    const details = b.errors
      .slice(0, 3)
      .map((e) => {
        const item = e as { field?: unknown; message?: unknown }
        return typeof item.message === 'string'
          ? `${typeof item.field === 'string' ? `${item.field}: ` : ''}${item.message}`
          : null
      })
      .filter((s): s is string => s !== null)
    if (details.length > 0) parts.push(details.join(' / '))
    if (b.errors.length > 3) parts.push(`ほか${b.errors.length - 3}件`)
  }
  return parts.length > 0 ? parts.join('：') : null
}

/** 確定済みの再送・古い取得の保管（新しいデータは入っていない）。成功として記録するが、失敗のアラートは解決しない */
export function isNoNewData(kind: RecordedKind, body: unknown): boolean {
  if (kind !== 'reservations') return false
  const data = (body as { data?: { duplicate?: unknown; status?: unknown } } | null)?.data
  return data?.duplicate === true || data?.status === 'ARCHIVED'
}

/**
 * 受け口の取り込みを1回ずつ記録する（#141・#144 — P0-2）。authenticateIntegrationKey の後に置く。
 * 応答を返す直前に記録を書く（記録が終わってから応答する。PC が応答を受けた時点で、画面にも記録が出ている）。
 * 記録に失敗しても応答は返す
 */
export function recordIntegrationRun(kind: RecordedKind) {
  return (req: Request, res: Response, next: NextFunction) => {
    const originalJson = res.json.bind(res)
    let recorded = false
    res.json = ((body: unknown) => {
      const principal = req.integration
      if (recorded || !principal) return originalJson(body)
      recorded = true
      // 検証の後なら zod 済みの本文、検証で落ちたなら送られてきた本文。どちらも行数と試行の印だけを見る
      const input = (req.body ?? {}) as { rows?: unknown; dryRun?: unknown }
      const status = res.statusCode < 400 ? 'SUCCEEDED' : 'FAILED'
      recordIntegrationRunService({
        tenantId: principal.tenantId,
        hotelId: principal.hotelId,
        integrationKeyId: principal.keyId,
        kind,
        status,
        dryRun: input.dryRun === true,
        rowCount: Array.isArray(input.rows) ? input.rows.length : null,
        httpStatus: res.statusCode,
        message: summarizeResponseBody(body),
        noNewData: isNoNewData(kind, body),
        clientIp: req.ip ?? null,
      })
        .catch((error) => logger.error({ err: error, hotelId: principal.hotelId }, '受信の記録に失敗しました'))
        .finally(() => originalJson(body))
      return res
    }) as Response['json']
    next()
  }
}
