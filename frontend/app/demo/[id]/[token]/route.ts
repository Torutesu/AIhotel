import { NextResponse, type NextRequest } from "next/server"
import { DemoTrialError } from "@/lib/demo-trials/core"
import { handle, clientIp, setSessionCookie, TRIAL_COOKIE } from "@/lib/demo-trials/server/http"
import { trialLinkLogin, TRIAL_SESSION_SECONDS } from "@/lib/demo-trials/server/service"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"

/** フラグメントに依存せずサーバーで署名を検証し、デモ限定Cookieを発行する。 */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string; token: string }> }) {
  return handle(request, {}, async (kv) => {
    const { id, token } = await context.params
    if (!/^demo-trial-[a-f0-9]{8,64}$/.test(id) || !/^v1\.[0-9]{1,12}\.[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new DemoTrialError(400, "デモリンクが正しくありません。担当者に新しいリンクをご確認ください")
    }
    const session = await trialLinkLogin(kv, id, token, clientIp(request))
    const destination = new URL("/", request.url)
    destination.searchParams.set("trial", id)
    const response = NextResponse.redirect(destination, 303)
    response.headers.set("Cache-Control", "private, no-store")
    response.headers.set("Referrer-Policy", "no-referrer")
    setSessionCookie(response, request, TRIAL_COOKIE, session.cookie, TRIAL_SESSION_SECONDS)
    return response
  })
}
