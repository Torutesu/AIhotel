import type { NextRequest } from "next/server"

import { clientIpOptionsFromEnv, resolveClientIp } from "@/lib/client-ip"

// 中継してはいけないホップバイホップヘッダー。
export const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  "host",
  "content-length",
])

// クライアントが偽装できる転送元ヘッダー。そのまま中継せず、解決した IP で入れ直す（#85）
const CLIENT_FORWARDING = new Set(["x-forwarded-for", "x-real-ip", "forwarded"])

/** Next.js の中継と backend だけが持つ共有秘密のヘッダー（R-2-3） */
export const BACKEND_PROXY_SECRET_HEADER = "x-aihotel-proxy-secret"

/**
 * バックエンドへ送るリクエストヘッダー。
 * X-Forwarded-For はクライアント IP 1つだけにする。バックエンドは TRUST_PROXY=1
 * （この Next.js の1段だけを信頼）で req.ip を取り、ログインのレート制限と監査ログに使う。
 * BACKEND_PROXY_SECRET を frontend/backend の両方に設定したときは、クライアントから送られた同名ヘッダーを捨てて入れ直す
 */
export function upstreamRequestHeaders(request: NextRequest, env: Record<string, string | undefined> = process.env): Headers {
  const out = new Headers()
  request.headers.forEach((value, key) => {
    const lower = key.toLowerCase()
    if (!HOP_BY_HOP.has(lower) && !CLIENT_FORWARDING.has(lower) && lower !== BACKEND_PROXY_SECRET_HEADER) out.append(key, value)
  })
  const clientIp = resolveClientIp(
    request.headers.get("x-forwarded-for"),
    clientIpOptionsFromEnv(env)
  )
  if (clientIp) out.set("x-forwarded-for", clientIp)
  if (env.BACKEND_PROXY_SECRET) out.set(BACKEND_PROXY_SECRET_HEADER, env.BACKEND_PROXY_SECRET)
  return out
}
