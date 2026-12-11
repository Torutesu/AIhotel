import type { NextRequest } from "next/server"
import { z } from "zod"
import { DemoTrialError } from "@/lib/demo-trials/core"
import { ADMIN_COOKIE, handle, ok, readJson } from "@/lib/demo-trials/server/http"
import { listOperators, manageOperator } from "@/lib/demo-trials/server/operators"
import { requirePlatform } from "@/lib/demo-trials/server/operations"
export const dynamic = "force-dynamic"
export const runtime = "nodejs"
const schema = z.object({ email: z.string().trim().email().max(254), action: z.enum(["invite", "reset", "disable", "enable"]) })
export async function GET(request: NextRequest) {
  return handle(request, { admin: true }, async (kv, actor) => { requirePlatform(actor); return ok(await listOperators(kv, request.cookies.get(ADMIN_COOKIE)!.value)) })
}
export async function POST(request: NextRequest) {
  return handle(request, { admin: true }, async (kv, actor) => {
    requirePlatform(actor)
    if (request.headers.get("origin") !== request.nextUrl.origin) throw new DemoTrialError(403, "運営画面から操作してください")
    const parsed = schema.safeParse(await readJson(request))
    if (!parsed.success) throw new DemoTrialError(400, "メールアドレスと操作を確認してください")
    const result = await manageOperator(kv, parsed.data, request.cookies.get(ADMIN_COOKIE)!.value)
    return ok({ email: result.email, expiresAt: result.expiresAt, url: result.fragment ? `${request.nextUrl.origin}/operator-setup#${result.fragment}` : null })
  })
}
