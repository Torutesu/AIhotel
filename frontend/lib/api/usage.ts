import { demoShared } from "./demo-shared";
import type { UsageEvent, UsageReport } from "@shared/types/usage";
import { isDemoModeEnabled } from "./client";
export async function trackUsage(event: UsageEvent, hotelId: string) {
  try {
    // 本番 backend の利用レポートは後続PR。ここではトライアルの共有KVだけへ記録する。
    if (!isDemoModeEnabled()) return;
    await fetch("/api/demo/usage", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ event, hotelId }),
      keepalive: true,
    });
  } catch {
    /* Analytics must never interrupt the hotel workflow. */
  }
}
export async function getUsageReport(): Promise<UsageReport> {
  return demoShared.usageReport();
}
