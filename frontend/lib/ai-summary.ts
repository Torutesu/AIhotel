import type { AiSummary } from "@/lib/api"

/** seed・デモ用に保存した固定文か。実際に Claude API が作った文章と見せないための判定 */
export function isSampleAiSummary(summary: Pick<AiSummary, "modelVersion">): boolean {
  const version = summary.modelVersion
  return typeof version === "string" && /^(seed|demo|mock)(-|$)/.test(version)
}
