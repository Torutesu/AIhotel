import { describe, expect, it } from "vitest";
import type { UsageAccount, UsageReport } from "@shared/types";
import { groupProductionUsage } from "./production-usage";

function account(patch: Partial<UsageAccount>): UsageAccount {
  return {
    id: "account",
    name: "account",
    tenantId: "tenant",
    tenantName: "顧客",
    userId: "user",
    userName: "利用者",
    days: [],
    ...patch,
  };
}

function report(accounts: UsageAccount[]): UsageReport {
  return { source: "customer", generatedAt: "2026-12-08T00:00:00.000Z", startedAt: null, accounts };
}

describe("groupProductionUsage", () => {
  it("groups counts and latest event times without dropping events", () => {
    const grouped = groupProductionUsage(
      report([
        account({
          id: "a",
          userId: "user-a",
          days: [
            {
              day: "2026-12-01",
              counts: { view_dashboard: 2, chat_failed: 1 },
              lastAt: "2026-12-01T01:00:00.000Z",
              lastByEvent: { view_dashboard: "2026-12-01T01:00:00.000Z", chat_failed: "2026-12-01T00:30:00.000Z" },
            },
          ],
        }),
        account({
          id: "b",
          userId: "user-b",
          userName: "別の利用者",
          days: [
            {
              day: "2026-12-01",
              counts: { view_dashboard: 3, chat_completed: 1 },
              lastAt: "2026-12-01T02:00:00.000Z",
              lastByEvent: { view_dashboard: "2026-12-01T02:00:00.000Z", chat_completed: "2026-12-01T02:00:00.000Z" },
            },
          ],
        }),
      ]),
      "customer",
    );

    expect(grouped.accounts).toHaveLength(1);
    expect(grouped.accounts[0].days[0].counts).toEqual({ view_dashboard: 5, chat_failed: 1, chat_completed: 1 });
    expect(grouped.accounts[0].days[0].lastByEvent?.view_dashboard).toBe("2026-12-01T02:00:00.000Z");
    expect(grouped.accounts[0].days[0].lastAt).toBe("2026-12-01T02:00:00.000Z");
  });

  it("combines one user across hotels and keeps identity fields", () => {
    const first = account({
      id: "hotel-a:user",
      tenantId: "tenant-a",
      tenantName: "顧客A",
      hotelId: "hotel-a",
      email: "user@example.test",
      userRole: "MANAGER",
      createdAt: "2026-01-01T00:00:00.000Z",
      lastLoginAt: "2026-12-01T00:00:00.000Z",
      days: [{ day: "2026-12-01", counts: { view_pricing: 1 }, lastAt: "2026-12-01T01:00:00.000Z" }],
    });
    const second = account({
      ...first,
      id: "hotel-b:user",
      tenantId: "tenant-b",
      tenantName: "顧客B",
      hotelId: "hotel-b",
      lastLoginAt: "2026-12-02T00:00:00.000Z",
      days: [{ day: "2026-12-02", counts: { view_pricing: 2 }, lastAt: "2026-12-02T01:00:00.000Z" }],
    });
    const grouped = groupProductionUsage(report([first, second]), "user");
    expect(grouped.accounts).toHaveLength(1);
    expect(grouped.accounts[0].email).toBe("user@example.test");
    expect(grouped.accounts[0].lastLoginAt).toBe("2026-12-02T00:00:00.000Z");
    expect(grouped.accounts[0].days.map((day) => day.day)).toEqual(["2026-12-01", "2026-12-02"]);
    expect(grouped.accounts[0].days[1].counts.view_pricing).toBe(2);
  });

  it("groups unassigned agencies together", () => {
    const grouped = groupProductionUsage(
      report([
        account({ id: "a", agencyId: null, tenantId: "tenant-a", days: [{ day: "2026-12-01", counts: { view_reports: 1 }, lastAt: "x" }] }),
        account({ id: "b", agencyId: null, tenantId: "tenant-b", days: [{ day: "2026-12-01", counts: { view_reports: 2 }, lastAt: "y" }] }),
      ]),
      "agency",
    );
    expect(grouped.accounts).toHaveLength(1);
    expect(grouped.accounts[0].name).toBe("未割り当て");
    expect(grouped.accounts[0].days[0].counts.view_reports).toBe(3);
  });
});
