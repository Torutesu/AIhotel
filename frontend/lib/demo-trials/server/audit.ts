/** 認証の診断イベント。入力本文・URL・Cookie・例外メッセージを絶対に渡さない。 */
export function authAudit(input: {
  requestId: string
  operation: "session" | "activate" | "operators" | "trial-session" | "protected-operation"
  method?: "GET" | "POST" | "PUT" | "DELETE" | "OTHER"
  action?: "invite" | "reset" | "disable" | "enable" | "invite_completed" | "reset_completed"
  subjectId?: string
  status: number
  reason: "login_rejected" | "session_missing" | "session_rejected" | "success" | "credential_or_session_invalid" | "forbidden" | "rate_limited" | "storage_unavailable" | "invalid_request" | "internal_error"
}) {
  try {
    console.info(JSON.stringify({
      event: "demo_auth", at: new Date().toISOString(),
      requestId: input.requestId, operation: input.operation, status: input.status, reason: input.reason, method: input.method, action: input.action,
      subjectId: /^[a-f0-9]{64}$/.test(input.subjectId ?? "") ? input.subjectId : undefined,
      environment: process.env.VERCEL_ENV === "production" ? "production" : "non-production",
      release: /^[a-f0-9]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA ?? "") ? process.env.VERCEL_GIT_COMMIT_SHA : undefined,
    }))
  } catch { /* ログ出力の障害で認証を失敗させない */ }
}
