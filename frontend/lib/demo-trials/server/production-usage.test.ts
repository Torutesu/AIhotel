import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UsageReport } from "@shared/types";
import { memoryKv, type DemoKv } from "./kv";
import { createAgency, platformIdentity } from "./operations";
import { productionUsage } from "./production-usage";

const KEY = "f".repeat(32);
const OWNERS = "operations:production-tenant-owners";

function backendReport(): UsageReport {
  return {
    source: "customer",
    generatedAt: "2026-12-08T00:00:00.000Z",
    startedAt: null,
    accounts: [
      {
        id: "tenant-a:user",
        name: "利用者A / ホテルA",
        tenantId: "tenant-a",
        tenantName: "顧客A",
        userId: "user-a",
        userName: "利用者A",
        days: [],
      },
      {
        id: "tenant-b:user",
        name: "利用者B / ホテルB",
        tenantId: "tenant-b",
        tenantName: "顧客B",
        userId: "user-b",
        userName: "利用者B",
        days: [],
      },
    ],
  };
}

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify({ success: true, data }), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

describe("productionUsage", () => {
  let kv: DemoKv;
  beforeEach(() => {
    kv = memoryKv();
    vi.stubEnv("OPERATIONS_USAGE_KEY", KEY);
    vi.stubEnv("OPERATIONS_USAGE_BACKEND_URL", "https://backend.example.test");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("signs the backend request and filters agency rows server-side", async () => {
    const owner = platformIdentity();
    const created = await createAgency(kv, owner, { name: "代理店A", email: "agency@example.test" });
    const actor = {
      id: created.account.id,
      role: "AGENCY" as const,
      name: created.account.name,
      email: created.account.email,
    };
    await kv.hset(OWNERS, "tenant-a", actor.id);
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(backendReport()));

    const report = await productionUsage(kv, actor);

    expect(report.accounts).toHaveLength(1);
    expect(report.accounts[0].tenantId).toBe("tenant-a");
    expect(report.accounts[0].agencyId).toBe(actor.id);
    expect(report.accounts[0].agencyName).toBe("代理店A");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [target, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(target.toString()).toBe("https://backend.example.test/api/v1/operations-usage/report");
    const body = JSON.parse(String(init.body));
    expect(body).toEqual({ actorId: actor.id, role: "AGENCY", tenantIds: ["tenant-a"] });
    const headers = init.headers as Record<string, string>;
    const expected = createHmac("sha256", KEY)
      .update(`${headers["x-usage-time"]}\nPOST\n/api/v1/operations-usage/report\n${init.body}`)
      .digest("hex");
    expect(headers["x-usage-signature"]).toBe(expected);
  });

  it("rejects insecure non-local backend URLs before sending the signed scope", async () => {
    vi.stubEnv("OPERATIONS_USAGE_BACKEND_URL", "http://backend.example.test");
    const fetchMock = vi.spyOn(globalThis, "fetch");
    await expect(productionUsage(kv, platformIdentity())).rejects.toThrow("接続設定");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fails closed when the server-to-server key is missing or too short", async () => {
    vi.stubEnv("OPERATIONS_USAGE_KEY", "short");
    await expect(productionUsage(kv, platformIdentity())).rejects.toThrow("未接続");
  });
});
