import { demoShared } from "./demo-shared";
import type { UsageEvent, UsageReport } from "@shared/types/usage";
import { isDemoModeEnabled, rawRequest } from "./client";
export async function trackUsage(event: UsageEvent, hotelId: string) {
  try {
    if (isDemoModeEnabled()) {
      await fetch("/api/demo/usage", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ event, hotelId }),
        keepalive: true,
      });
    } else {
      // 計測のために認証状態を延長しない。期限切れならそのイベントだけを落とす。
      await rawRequest(
        "/api/v1/usage",
        {
          method: "POST",
          body: JSON.stringify({ event, hotelId }),
          keepalive: true,
        },
        false,
      );
    }
  } catch {
    /* Analytics must never interrupt the hotel workflow. */
  }
}
/** 運営コンソールの「トライアル」タブ用。本番顧客の集計は production-usage 側のBFFを使う。 */
export async function getTrialUsageReport(): Promise<UsageReport> {
  return demoShared.usageReport();
}
