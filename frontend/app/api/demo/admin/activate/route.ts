import { type NextRequest } from "next/server"
import { z } from "zod"
import { PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH } from "@shared/validation"
import { DemoTrialError } from "@/lib/demo-trials/core"
import { clientIp, handle, isAdminConsole, ok, readJson } from "@/lib/demo-trials/server/http"
import { consumeOperatorLink } from "@/lib/demo-trials/server/operators"
import { activateAdditionalAdmin } from "@/lib/demo-trials/server/service"

export const dynamic = "force-dynamic"
export const runtime = "nodejs"
const schema = z.object({
  id: z.string().regex(/^[a-f0-9]{64}$/),
  token: z.string().regex(/^[a-f0-9]{64}$/),
  password: z.string().min(PASSWORD_MIN_LENGTH).max(PASSWORD_MAX_LENGTH).regex(/[A-Z]/).regex(/[a-z]/).regex(/[0-9]/),
})

/** 運用担当者が作成した一度限りの招待トークンを認証して追加。既存アカウントは変更しない */
export async function POST(request: NextRequest) {
  return handle(request, {}, async (kv) => {
    if (!isAdminConsole()) throw new DemoTrialError(403, "この URL では運営の登録はできません")
    if (request.headers.get("origin") !== request.nextUrl.origin) throw new DemoTrialError(403, "この操作は運営画面から行ってください")
    const parsed = schema.safeParse(await readJson(request))
    if (!parsed.success) throw new DemoTrialError(400, `パスワードは${PASSWORD_MIN_LENGTH}〜${PASSWORD_MAX_LENGTH}文字で英大文字・英小文字・数字を含めてください。招待リンクも確認してください`)
    const { id, token, password } = parsed.data
    return ok(await consumeOperatorLink(kv, id, token, password, Date.now(), clientIp(request)) ?? await activateAdditionalAdmin(kv, id, token, password, clientIp(request)))
  })
}
