import { type NextRequest } from "next/server"
import { z } from "zod"
import { PASSWORD_RULE_TEXT } from "@shared/validation"
import { newPasswordSchema } from "@/lib/password-policy"
import { DemoTrialError } from "@/lib/demo-trials/core"
import { clientIp, handle, isAdminConsole, ok, readJson } from "@/lib/demo-trials/server/http"
import { consumeOperatorLink } from "@/lib/demo-trials/server/operators"
import { activateAdditionalAdmin } from "@/lib/demo-trials/server/service"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"
const schema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  // 本体のパスワード方針（shared/validation）と同じ条件
  password: newPasswordSchema(),
})

/** 運用担当者が作成した一度限りの招待トークンを認証して追加。既存アカウントは変更しない */
export async function POST(request: NextRequest) {
  return handle(request, {}, async (kv) => {
    if (!isAdminConsole()) throw new DemoTrialError(403, "この URL では運営の登録はできません")
    if (request.headers.get("origin") !== request.nextUrl.origin) throw new DemoTrialError(403, "この操作は運営画面から行ってください")
    const parsed = schema.safeParse(await readJson(request))
    if (!parsed.success) throw new DemoTrialError(400, `パスワードは${PASSWORD_RULE_TEXT}。招待リンクも確認してください`)
    const { id, token, password } = parsed.data
    return ok(await consumeOperatorLink(kv, id, token, password, Date.now(), clientIp(request)) ?? await activateAdditionalAdmin(kv, id, token, password, clientIp(request)))
  })
}
