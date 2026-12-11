import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { memoryKv } from "./kv";
import {
  createAgency,
  agencyLogin,
  operationsSession,
  platformIdentity,
  listAgencies,
  updateAgency,
  saveCustomer,
  listCustomers,
} from "./operations";
import {
  adminLogin,
  createTrial,
  listTrials,
  trialLoginInfo,
  updateTrial,
  resetTrialPassword,
  deleteTrial,
  assignTrial,
  trialLogin,
  trialLinkLogin,
  activateAdditionalAdmin,
  operatorId,
  operatorKey,
} from "./service";
import { manageOperator } from "./operators";
let kv = memoryKv();
vi.mock("./kv", async (original) => ({
  ...(await original<typeof import("./kv")>()),
  kvConfigFromEnv: () => ({}),
  upstashKv: () => kv,
}));
import {
  GET as getTrial,
  PUT as putTrial,
  DELETE as removeTrial,
} from "@/app/api/demo/trials/[id]/route";
import { POST as reset } from "@/app/api/demo/trials/[id]/reset-password/route";
import { PUT as assign } from "@/app/api/demo/trials/[id]/assignment/route";
import { GET as getAgencies } from "@/app/api/demo/operations/agencies/route";
import { GET as getOperators } from "@/app/api/demo/admin/operators/route";
import { handle, ok } from "./http";
import { GET as getCustomers } from "@/app/api/demo/operations/customers/route";
import {
  GET as getCustomerDetail,
  PUT as editCustomer,
} from "@/app/api/demo/operations/customers/[id]/route";
const owner = platformIdentity();
async function setup() {
  await adminLogin(kv, "test-owner-password", null);
  const a = await createAgency(kv, owner, {
    name: "Agency A",
    email: "a@example.test",
  });
  const b = await createAgency(kv, owner, {
    name: "Agency B",
    email: "b@example.test",
  });
  return {
    a,
    b,
    aa: await agencyLogin(kv, a.account.email, a.password, null),
    bb: await agencyLogin(kv, b.account.email, b.password, null),
  };
}
describe("operations agency isolation", () => {
  beforeEach(() => {
    kv = memoryKv();
    vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true");
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true");
    vi.stubEnv("DEMO_ADMIN_EMAIL", "owner@example.test");
    vi.stubEnv("DEMO_TRIAL_CREDENTIALS_KEY", "e".repeat(64));
    vi.stubEnv("DEMO_PUBLIC_URL", "https://public.example.test");
  });
  it("scope is server identity; platform sees all, agencies only owned trials", async () => {
    const { aa, bb } = await setup();
    const input = { name: "Customer A", kind: "PROSPECT_HOTEL" as const };
    const a = await createTrial(
      kv,
      input,
      Date.now(),
      aa.identity,
      bb.identity.id,
    );
    const b = await createTrial(
      kv,
      { ...input, name: "Customer B" },
      Date.now(),
      bb.identity,
    );
    const legacy = await createTrial(kv, { ...input, name: "Unassigned" });
    expect(a.trial.agencyId).toBe(aa.identity.id);
    await trialLogin(kv, a.trial.loginEmail!, a.password, null);
    expect(
      (await listTrials(kv, Date.now(), aa.identity)).map((t) => t.id),
    ).toEqual([a.trial.id]);
    expect(await listTrials(kv, Date.now(), owner)).toHaveLength(3);
    for (const other of [b.trial, legacy.trial]) {
      await expect(
        trialLoginInfo(kv, other.id, Date.now(), aa.identity),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        updateTrial(kv, other.id, { isActive: false }, Date.now(), aa.identity),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        resetTrialPassword(kv, other.id, Date.now(), aa.identity),
      ).rejects.toMatchObject({ status: 404 });
      await expect(
        deleteTrial(kv, other.id, aa.identity),
      ).rejects.toMatchObject({ status: 404 });
    }
    await assignTrial(kv, a.trial.id, bb.identity.id);
    expect(await listTrials(kv, Date.now(), aa.identity)).toEqual([]);
  });
  it("revokes signed sessions immediately on stop and reset; cannot forge or escalate", async () => {
    const { a, aa } = await setup();
    expect((await operationsSession(kv, aa.cookie))?.role).toBe("AGENCY");
    expect(await operationsSession(kv, aa.cookie + "x")).toBeNull();
    expect(
      await operationsSession(kv, aa.cookie.replace(a.account.id, "platform")),
    ).toBeNull();
    await expect(listAgencies(kv, aa.identity)).rejects.toMatchObject({
      status: 403,
    });
    await updateAgency(kv, owner, a.account.id, { active: false });
    expect(await operationsSession(kv, aa.cookie)).toBeNull();
    await expect(
      agencyLogin(kv, a.account.email, a.password, null),
    ).rejects.toMatchObject({ status: 401 });
    await updateAgency(kv, owner, a.account.id, { active: true });
    expect(await operationsSession(kv, aa.cookie)).toBeNull();
    const current = await agencyLogin(kv, a.account.email, a.password, null);
    const changed = await updateAgency(kv, owner, a.account.id, {
      resetPassword: true,
    });
    expect(await operationsSession(kv, current.cookie)).toBeNull();
    await expect(
      agencyLogin(kv, a.account.email, a.password, null),
    ).rejects.toMatchObject({ status: 401 });
    expect(
      (await agencyLogin(kv, a.account.email, changed.password!, null)).identity
        .role,
    ).toBe("AGENCY");
  });
  it("customer assignments cannot be changed by agencies or retrieved across scope", async () => {
    const { aa, bb } = await setup();
    const customer = await saveCustomer(kv, aa.identity, {
      name: "A",
      agencyId: bb.identity.id,
    });
    expect(customer.agencyId).toBe(aa.identity.id);
    expect(await listCustomers(kv, bb.identity)).toEqual([]);
    await expect(
      saveCustomer(kv, bb.identity, { name: "Stolen" }, customer.id),
    ).rejects.toMatchObject({ status: 404 });
    await saveCustomer(kv, owner, { agencyId: bb.identity.id }, customer.id);
    expect(await listCustomers(kv, aa.identity)).toEqual([]);
    expect((await listCustomers(kv, bb.identity))[0].id).toBe(customer.id);
  });
  it("enforces boundaries in all HTTP handlers, including credentials, mutations and external deployments", async () => {
    const { aa, bb } = await setup();
    const b = await createTrial(
      kv,
      { name: "Secret B", kind: "DEALER" },
      Date.now(),
      bb.identity,
    );
    const c = await saveCustomer(kv, bb.identity, { name: "Secret company" });
    const req = (method = "GET", body?: object) =>
      new NextRequest("https://ops.example.test/api/demo/test", {
        method,
        headers: { cookie: `demo_admin=${aa.cookie}` },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
    const ctx = { params: Promise.resolve({ id: b.trial.id }) };
    expect((await getTrial(req(), ctx)).status).toBe(404);
    expect((await putTrial(req("PUT", { name: "Hacked" }), ctx)).status).toBe(
      404,
    );
    expect((await removeTrial(req("DELETE"), ctx)).status).toBe(404);
    expect((await reset(req("POST"), ctx)).status).toBe(404);
    expect(
      (await assign(req("PUT", { agencyId: aa.identity.id }), ctx)).status,
    ).toBe(403);
    expect((await getAgencies(req())).status).toBe(403);
    expect((await getOperators(req())).status).toBe(403);
    expect((await (await getCustomers(req())).json()).data).toEqual([]);
    expect(
      (
        await editCustomer(req("PUT", { name: "hack" }), {
          params: Promise.resolve({ id: c.id }),
        })
      ).status,
    ).toBe(404);
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "false");
    expect((await getCustomers(req())).status).toBe(403);
    expect((await getTrial(req(), ctx)).status).toBe(403);
  });
  it("does not return secrets in account lists; prevents duplicate normalized logins", async () => {
    await setup();
    expect(JSON.stringify(await listAgencies(kv, owner))).not.toMatch(
      /password|signingKey/,
    );
    await expect(
      createAgency(kv, owner, { name: "Again", email: " A@example.test " }),
    ).rejects.toMatchObject({ status: 409 });
  });
  it("keeps an inactive existing assignment editable without allowing a new inactive assignment", async () => {
    const { a, aa } = await setup();
    const customer = await saveCustomer(kv, aa.identity, { name: "Existing" });
    await updateAgency(kv, owner, a.account.id, { active: false });
    const updated = await saveCustomer(kv, owner, { note: "still editable" }, customer.id);
    expect(updated.agencyId).toBe(a.account.id);
    await expect(
      saveCustomer(kv, owner, { name: "New", agencyId: a.account.id }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("releases a reserved login email when account persistence fails", async () => {
    await adminLogin(kv, "test-owner-password", null);
    const original = kv.hset.bind(kv);
    let failOnce = true;
    kv.hset = async (key, field, value) => {
      if (failOnce && key === "operations:accounts") {
        failOnce = false;
        throw new Error("storage interrupted");
      }
      return original(key, field, value);
    };
    await expect(
      createAgency(kv, owner, { name: "Retry", email: "retry@example.test" }),
    ).rejects.toThrow("storage interrupted");
    await expect(
      createAgency(kv, owner, { name: "Retry", email: "retry@example.test" }),
    ).resolves.toMatchObject({ account: { email: "retry@example.test" } });
  });

  it("prevents unusable shared emails across agency and operator accounts", async () => {
    await adminLogin(kv, "test-owner-password", null);
    const email = "shared@example.test";
    await kv.setIfAbsent(
      operatorKey(operatorId(email)),
      JSON.stringify({ email, passwordHash: "existing", signingKey: "existing" }),
    );
    await expect(
      createAgency(kv, owner, { name: "Shared", email }),
    ).rejects.toMatchObject({ status: 400 });
    const agency = await createAgency(kv, owner, {
      name: "Agency",
      email: "agency-only@example.test",
    });
    await expect(
      manageOperator(kv, { email: agency.account.email, action: "invite" }, "test-session"),
    ).rejects.toMatchObject({ status: 400 });

    const collidingOperator = {
      email: agency.account.email,
      passwordHash: "existing",
      signingKey: "existing",
    };
    await kv.setIfAbsent(
      operatorKey(operatorId(agency.account.email)),
      JSON.stringify(collidingOperator),
    );
    await expect(
      manageOperator(kv, { email: agency.account.email, action: "disable" }, "test-session"),
    ).resolves.toMatchObject({ email: agency.account.email });
    await expect(
      manageOperator(kv, { email: agency.account.email, action: "enable" }, "test-session"),
    ).rejects.toMatchObject({ status: 400 });

    const token = "legacy-invite-token";
    vi.stubEnv("DEMO_OPERATOR_INVITES", JSON.stringify([{
      email: agency.account.email,
      tokenHash: createHash("sha256").update(token).digest("hex"),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    }]));
    await expect(
      activateAdditionalAdmin(kv, operatorId(agency.account.email), token, "Password1234", null),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("does not restore transferred ownership when a trial login write races", async () => {
    const { aa } = await setup();
    const issued = await createTrial(
      kv,
      { name: "Race target", kind: "PROSPECT_HOTEL" },
      Date.now(),
      aa.identity,
    );
    const original = kv.hashCompareAndSet.bind(kv);
    kv.hashCompareAndSet = async (key, field, before, value) =>
      key === "demo:trials" ? false : original(key, field, before, value);
    await expect(
      trialLogin(kv, issued.trial.loginEmail!, issued.password, null),
    ).rejects.toMatchObject({ status: 409 });
    const token = new URL(issued.shareUrl!).pathname.split("/")[3];
    await expect(
      trialLinkLogin(kv, issued.trial.id, token, null),
    ).rejects.toMatchObject({ status: 409 });
  });

  it("rejects stale concurrent agency writes instead of undoing suspension", async () => {
    const { a } = await setup();
    const original = kv.hashCompareAndSet.bind(kv);
    let release!: () => void;
    const paused = new Promise<void>((resolve) => {
      release = resolve;
    });
    let reached!: () => void;
    const ready = new Promise<void>((resolve) => {
      reached = resolve;
    });
    kv.hashCompareAndSet = async (key, field, before, value) => {
      if (JSON.parse(value).name === "Changed") {
        reached();
        await paused;
      }
      return original(key, field, before, value);
    };
    const pending = updateAgency(kv, owner, a.account.id, { name: "Changed" });
    await ready;
    await updateAgency(kv, owner, a.account.id, { active: false });
    release();
    await expect(pending).rejects.toMatchObject({ status: 409 });
    expect(
      (await listAgencies(kv, owner)).find((x) => x.id === a.account.id)
        ?.active,
    ).toBe(false);
  });
  it("links only same-owner trials and preserves append-only contact history", async () => {
    const { aa, bb } = await setup();
    const own = await createTrial(
      kv,
      { name: "Own", kind: "PROSPECT_HOTEL" },
      Date.now(),
      aa.identity,
    );
    const other = await createTrial(
      kv,
      { name: "Other", kind: "PROSPECT_HOTEL" },
      Date.now(),
      bb.identity,
    );
    await expect(
      saveCustomer(kv, aa.identity, {
        name: "Customer",
        trialIds: [other.trial.id],
      }),
    ).rejects.toMatchObject({ status: 400 });
    const c = await saveCustomer(kv, aa.identity, {
      name: "Customer",
      trialIds: [own.trial.id],
      activity: "First contact",
    });
    const updated = await saveCustomer(
      kv,
      aa.identity,
      { activity: "Follow up", history: [] },
      c.id,
    );
    expect(updated.history?.map((h) => h.text)).toEqual([
      "First contact",
      "Follow up",
    ]);
    const req = (cookie: string) =>
      new NextRequest(
        `https://admin.example.test/api/demo/operations/customers/${c.id}`,
        { headers: { cookie: `demo_admin=${cookie}` } },
      );
    const params = { params: Promise.resolve({ id: c.id }) };
    await kv.setIfAbsent(
      `usage:trial:${own.trial.id}`,
      JSON.stringify([
        {
          day: "2099-01-01",
          counts: { view_dashboard: 1 },
          lastAt: "2099-01-01T00:00:00.000Z",
        },
      ]),
    );
    expect((await getCustomerDetail(req(bb.cookie), params)).status).toBe(404);
    const detail = (await (await getCustomerDetail(req(aa.cookie), params)).json())
      .data;
    expect(detail.trials).toHaveLength(1);
    expect(detail.report.accounts.map((account: { id: string }) => account.id)).toEqual([
      own.trial.id,
    ]);
    await assignTrial(kv, own.trial.id, bb.identity.id);
    const after = (
      await (await getCustomerDetail(req(aa.cookie), params)).json()
    ).data;
    expect(after.trials).toEqual([]);
    expect(after.report.accounts).toEqual([]);
    const unrelatedEdit = await saveCustomer(
      kv,
      aa.identity,
      { note: "unrelated edit" },
      c.id,
    );
    expect(unrelatedEdit.trialIds).toEqual([]);
  });

  it("returns issued credentials when only audit persistence fails", async () => {
    const { aa } = await setup();
    const original = kv.hset.bind(kv);
    kv.hset = async (key, field, value) => {
      if (key === "operations:audit") throw new Error("audit unavailable");
      return original(key, field, value);
    };
    const req = new NextRequest("https://admin.example.test/api/demo/trials", {
      method: "POST",
      headers: { cookie: `demo_admin=${aa.cookie}` },
    });
    const response = await handle(req, { admin: true }, async (kv, actor) =>
      ok(
        await createTrial(
          kv,
          { name: "Issued once", kind: "PROSPECT_HOTEL" },
          Date.now(),
          actor,
        ),
      ),
    );
    expect(response.status).toBe(200);
    expect((await response.json()).data.password).toBeTruthy();
    expect(await listTrials(kv, Date.now(), aa.identity)).toHaveLength(1);
  });

  it("records target ids for access-changing operations in the audit trail", async () => {
    const cookie = await adminLogin(kv, "test-owner-password", null);
    const req = new NextRequest(
      "https://admin.example.test/api/demo/production-usage",
      {
        method: "PUT",
        headers: { cookie: `demo_admin=${cookie}` },
      },
    );
    const response = await handle(req, { admin: true }, async () =>
      ok({ tenantId: "tenant-a", agencyId: null }),
    );
    expect(response.status).toBe(200);
    const entries = Object.values(await kv.hgetall("operations:audit")).map(
      (entry) => JSON.parse(entry),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      method: "PUT",
      path: "/api/demo/production-usage",
      tenantId: "tenant-a",
      agencyId: null,
    });
  });
});
