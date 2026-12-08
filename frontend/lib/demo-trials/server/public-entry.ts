/** 配布プロジェクトで明示的に公開した1件だけを自動認証する。運営・実運用では無効。 */
export function publicTrialAccess(
  env: Record<string, string | undefined>,
  requestedTrial: string | string[] | undefined,
): { trialId: string; token: string } | undefined {
  if (env.NEXT_PUBLIC_DEMO_MODE !== "true" || env.NEXT_PUBLIC_DEMO_ADMIN_CONSOLE === "true") return undefined
  const match = /^\/demo\/(demo-trial-[a-f0-9]{8,64})\/(v1\.[0-9]{1,12}\.[A-Za-z0-9_-]{43})$/.exec(env.DEMO_PUBLIC_ENTRY_PATH ?? "")
  if (!match || (requestedTrial !== undefined && requestedTrial !== match[1])) return undefined
  return { trialId: match[1], token: match[2] }
}
