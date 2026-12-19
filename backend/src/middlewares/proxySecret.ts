import { timingSafeEqual } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'

import { config } from '../lib/config.js'

export const PROXY_SECRET_HEADER = 'x-aihotel-proxy-secret'

function secretEquals(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8')
  const b = Buffer.from(expected, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Next.js の API 中継だけが /api/v1 を呼べるようにする任意の共有秘密（R-2-3）。
 * backend をインターネットへ直接公開する構成では、直接の呼び出し側が X-Forwarded-For を
 * 自由に偽装できてしまう。BACKEND_PROXY_SECRET を設定したときだけ、連携キー受け口以外で
 * このヘッダーを要求する。連携キー受け口は取得 PC が直接呼ぶため対象外（鍵で認証する）。
 * 運営計測の受け口も運営用 Next.js が直接呼ぶため対象外（HMAC署名で認証する）。
 * 不一致は 404 にし、公開ルートの有無を推測しにくくする。
 */
export function requireProxySecret(secret: string | undefined = config.BACKEND_PROXY_SECRET) {
  return (req: Request, res: Response, next: NextFunction) => {
    if (!secret) return next()
    if (/^\/api\/v1\/integrations(?:\/|$)/.test(req.originalUrl)) return next()
    if (req.method === 'POST' && /^\/api\/v1\/operations-usage\/(?:report|tenants)$/.test(req.originalUrl)) return next()
    const presented = req.get(PROXY_SECRET_HEADER)
    if (presented && secretEquals(presented, secret)) return next()
    res.status(404).json({ success: false, error: 'Not Found' })
  }
}
