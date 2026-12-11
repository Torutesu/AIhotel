// app/api/demo/ のルートの共通処理（サーバー専用）。
//
// - デモモード（NEXT_PUBLIC_DEMO_MODE=true）のビルドでだけ動く。本番ビルドではすべて 404
// - 共有保存（Upstash）が未設定なら 503。画面は GET /api/demo/status を見てブラウザ内の保存に切り替える
// - 運営の操作は運営用 URL（NEXT_PUBLIC_DEMO_ADMIN_CONSOLE=true）で、運営の Cookie があるときだけ
// - レスポンスはバックエンドと同じ { success, data } / { success: false, error } の形

import { randomUUID } from "node:crypto"
import { authAudit } from "./audit"
import { NextResponse, type NextRequest } from "next/server"

import { clientIpOptionsFromEnv, resolveClientIp } from "@/lib/client-ip"
import { DemoTrialError } from "../core"
import { DemoStorageError, kvConfigFromEnv, upstashKv, type DemoKv } from "./kv"
import { operationsSession } from "./operations"
import type { OperationsIdentity } from "@/lib/operations-types"

export const ADMIN_COOKIE = "demo_admin"
export const TRIAL_COOKIE = "demo_trial"
const COOKIE_PATH = "/api/demo"

export function isDemoBuild(): boolean {
  return process.env.NEXT_PUBLIC_DEMO_MODE === "true"
}

export function isAdminConsole(): boolean {
  return process.env.NEXT_PUBLIC_DEMO_ADMIN_CONSOLE === "true"
}

export function sharedKv(): DemoKv | null {
  const config = kvConfigFromEnv(process.env)
  return config ? upstashKv(config) : null
}

export function clientIp(request: NextRequest): string | null {
  return resolveClientIp(request.headers.get("x-forwarded-for"), clientIpOptionsFromEnv(process.env))
}

export function ok<T>(data: T, status = 200): NextResponse {
  return NextResponse.json({ success: true, data }, { status, headers: { "Cache-Control": "private, no-store" } })
}

function fail(status: number, error: string): NextResponse {
  return NextResponse.json({ success: false, error }, { status, headers: { "Cache-Control": "private, no-store" } })
}

export function setSessionCookie(response: NextResponse, request: NextRequest, name: string, value: string, maxAge: number) {
  response.cookies.set(name, value, {
    httpOnly: true,
    secure: request.nextUrl.protocol === "https:",
    sameSite: "strict",
    path: COOKIE_PATH,
    maxAge,
  })
}

export function clearSessionCookie(response: NextResponse, name: string) {
  response.cookies.set(name, "", { httpOnly: true, sameSite: "strict", path: COOKIE_PATH, maxAge: 0 })
}

export async function readJson(request: NextRequest): Promise<Record<string, unknown>> {
  const body = await request.json().catch(() => null)
  if (!body || typeof body !== "object" || Array.isArray(body)) throw new DemoTrialError(400, "入力が正しくありません")
  return body as Record<string, unknown>
}

interface HandlerOptions {
  /** 運営の操作（運営用 URL ＋ 運営の Cookie が必要） */
  admin?: boolean
}

/** デモのルートを包む。無効なビルド・未設定・権限なし・想定内のエラーをここで応答にする */
async function executeHandler(
  request: NextRequest,
  options: HandlerOptions,
  run: (kv: DemoKv, actor: OperationsIdentity) => Promise<NextResponse>,
): Promise<NextResponse> {
  if (!isDemoBuild()) return fail(404, "見つかりません")
  const kv = sharedKv()
  if (!kv) return fail(503, "デモの共有保存が設定されていません")
  try {
    let actor: OperationsIdentity | null = null
    if (options.admin) {
      if (!isAdminConsole()) return fail(403, "この URL では運営の操作はできません")
      actor = await operationsSession(kv, request.cookies.get(ADMIN_COOKIE)?.value)
      if (!actor) {
        return fail(401, "運営としてログインし直してください")
      }
    }
    const response = await run(kv, actor!)
    if (actor && response.status < 400 && (request.method !== "GET" || /^\/api\/demo\/trials\/[^/]+$/.test(request.nextUrl.pathname))) {
      const body = await response.clone().json().catch(() => null)
      const data = body?.data
      const target: Record<string, string | null> = {}
      if (data && typeof data === "object" && !Array.isArray(data)) {
        for (const key of ["tenantId", "agencyId", "trialId", "customerId", "operatorId"]) {
          const value = (data as Record<string, unknown>)[key]
          if (typeof value === "string" || value === null) target[key] = value
        }
      }
      await kv.hset("operations:audit", randomUUID(), JSON.stringify({
        actorId: actor.id,
        role: actor.role,
        method: request.method,
        path: request.nextUrl.pathname,
        ...target,
        at: new Date().toISOString(),
      })).catch(() => { console.error("[operations:audit] 保存済みの操作の監査記録に失敗しました") })
    }
    return response
  } catch (err) {
    if (err instanceof DemoTrialError) return fail(err.status, err.message)
    if (err instanceof DemoStorageError) return fail(503, "共有保存に接続できません。時間をおいてもう一度お試しください")
    // 外部サービスの例外には認証情報が含まれ得るため、生のmessageを出力しない。
    return fail(500, "処理に失敗しました。時間をおいてもう一度お試しください")
  }
}

/** requestIdはサーバー生成。利用者入力を診断ログへ流さない。 */
export async function handle(request: NextRequest, options: HandlerOptions, run: (kv: DemoKv, actor: OperationsIdentity) => Promise<NextResponse>): Promise<NextResponse> {
  const requestId = randomUUID()
  const response = await executeHandler(request, options, run)
  response.headers.set("X-Request-Id", requestId)
  const path = request.nextUrl.pathname
  const operation = path.endsWith("/admin/session") ? "session" : path.endsWith("/admin/activate") ? "activate" : path.endsWith("/admin/operators") ? "operators" : path.endsWith("/trial-session") ? "trial-session" : "protected-operation"
  if (options.admin || operation !== "protected-operation") {
    const body = await response.clone().json().catch(() => null)
    const status = response.status === 200 && (body?.data?.loggedIn === false || body?.data?.active === false || body?.data === null && request.method === "POST") ? 401 : response.status
    // Only classify facts known at this boundary. Do not infer expiry from an unverified cookie.
    const unauthorizedReason = operation === "session" && request.method === "POST"
      ? "login_rejected"
      : options.admin
        ? request.cookies.get(ADMIN_COOKIE)?.value ? "session_rejected" : "session_missing"
        : "credential_or_session_invalid"
    const reason = status < 400 ? "success" : status === 401 ? unauthorizedReason : status === 403 ? "forbidden" : status === 429 ? "rate_limited" : status === 503 ? "storage_unavailable" : status < 500 ? "invalid_request" : "internal_error"
    authAudit({ requestId, operation, status, reason, method: request.method === "GET" || request.method === "POST" || request.method === "PUT" || request.method === "DELETE" ? request.method : "OTHER" })
  }
  return response
}
