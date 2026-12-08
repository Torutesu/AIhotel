// 運営のログイン（運営用 URL だけ）。まだ登録が無ければ、このパスワードを運営のパスワードとして登録する

import { NextResponse, type NextRequest } from "next/server"

import { DemoTrialError } from "@/lib/demo-trials/core"
import {
  ADMIN_COOKIE, clearSessionCookie, clientIp, handle, isAdminConsole, ok, readJson, setSessionCookie,
} from "@/lib/demo-trials/server/http"
import { ADMIN_SESSION_SECONDS, additionalAdminLogin, adminLogin, operatorKey } from "@/lib/demo-trials/server/service"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

export async function POST(request: NextRequest) {
  return handle(request, {}, async (kv) => {
    if (!isAdminConsole()) throw new DemoTrialError(403, "この URL では運営としてログインできません")
    const { email, password } = await readJson(request)
    // 運営 ID はサーバー専用の環境変数で管理する。公開コードには含めない。
    const adminEmail = process.env.DEMO_ADMIN_EMAIL?.trim().toLowerCase()
    if (!adminEmail) throw new DemoTrialError(503, "運営ログインが設定されていません")
    if (typeof email !== "string" || email.length > 254) return ok({ loggedIn: false })
    if (typeof password !== "string" || password.length === 0 || password.length > 200) {
      throw new DemoTrialError(400, "パスワードを入力してください")
    }
    const cookie = email.trim().toLowerCase() === adminEmail
      ? await adminLogin(kv, password, clientIp(request))
      : await additionalAdminLogin(kv, email, password, clientIp(request))
    if (!cookie) return ok({ loggedIn: false })
    const response = ok({ loggedIn: true })
    setSessionCookie(response, request, ADMIN_COOKIE, cookie, ADMIN_SESSION_SECONDS)
    return response
  })
}

export async function DELETE() {
  const response = NextResponse.json({ success: true, data: null })
  clearSessionCookie(response, ADMIN_COOKIE)
  return response
}

/** 保存済みの表示状態だけで運営画面を復元せず、署名Cookieの有効性を確認する。 */
export async function GET(request: NextRequest) {
  return handle(request, { admin: true }, async kv => {
    const cookie = request.cookies.get(ADMIN_COOKIE)!.value
    const email = cookie.startsWith("op.")
      ? (JSON.parse((await kv.get(operatorKey(cookie.split(".")[1])))!) as {email: string}).email
      : process.env.DEMO_ADMIN_EMAIL?.trim().toLowerCase()
    return ok({ loggedIn: true, email })
  })
}
