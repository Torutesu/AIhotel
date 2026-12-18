import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { DemoTrialError } from "@/lib/demo-trials/core"

const mocks = vi.hoisted(() => ({
  adminLogin: vi.fn(async () => "test-session"),
  additionalAdminLogin: vi.fn(),
  agencyLogin: vi.fn(),
  operationsSession: vi.fn(async (): Promise<import("@/lib/operations-types").OperationsIdentity> => ({ id: "platform", role: "PLATFORM_ADMIN", name: "全体管理者", email: "owner@example.test" })),
}))
vi.mock("./service", () => ({ ADMIN_SESSION_SECONDS: 3600, adminLogin: mocks.adminLogin, additionalAdminLogin: mocks.additionalAdminLogin }))
vi.mock("./operations", () => ({ agencyLogin: mocks.agencyLogin, operationsSession: mocks.operationsSession }))
vi.mock("./http", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./http")>()
  return { ...actual, handle: async (_request: unknown, _options: unknown, fn: (kv: unknown) => unknown) => fn({}) }
})
import { POST } from "@/app/api/demo/admin/session/route"

function request(email: string) {
  return new NextRequest("https://example.test/api/demo/admin/session", {
    method: "POST", body: JSON.stringify({ email, password: "test-only-password" }),
  })
}

describe("運営 ID のサーバー照合", () => {
  beforeEach(() => {
    mocks.adminLogin.mockClear()
    mocks.additionalAdminLogin.mockReset()
    mocks.additionalAdminLogin.mockRejectedValue(new DemoTrialError(401, "invalid"))
    mocks.agencyLogin.mockReset()
    mocks.agencyLogin.mockRejectedValue(new DemoTrialError(401, "invalid"))
    mocks.operationsSession.mockReset()
    mocks.operationsSession.mockResolvedValue({ id: "platform", role: "PLATFORM_ADMIN" as const, name: "全体管理者", email: "owner@example.test" })
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
    vi.stubEnv("DEMO_ADMIN_EMAIL", "owner@example.test")
  })
  it("設定された ID と一致したときだけパスワード認証する", async () => {
    const response = await POST(request(" OWNER@example.test "))
    expect(mocks.adminLogin).toHaveBeenCalledOnce()
    expect(await response.json()).toEqual({ success: true, data: { loggedIn: true, email: "owner@example.test", identity: { id: "platform", role: "PLATFORM_ADMIN", name: "全体管理者", email: "owner@example.test" } } })
    expect(response.cookies.get("demo_admin")?.value).toBe("test-session")
  })
  it("別の ID は追加運営と代理店の両方で失敗したら Cookie を発行しない", async () => {
    await expect(POST(request("visitor@example.test"))).rejects.toMatchObject({ status: 401 })
    expect(mocks.adminLogin).not.toHaveBeenCalled()
    expect(mocks.additionalAdminLogin).toHaveBeenCalledOnce()
    expect(mocks.agencyLogin).toHaveBeenCalledOnce()
  })

  it("追加運営でなくても代理店として認証できる", async () => {
    mocks.agencyLogin.mockResolvedValue({ cookie: "agency-session", identity: { id: "agency-1", role: "AGENCY" as const, name: "代理店", email: "agency@example.test" } })
    mocks.operationsSession.mockResolvedValue({ id: "agency-1", role: "AGENCY" as const, name: "代理店", email: "agency@example.test" })
    const response = await POST(request("agency@example.test"))
    expect(mocks.additionalAdminLogin).toHaveBeenCalledOnce()
    expect(mocks.agencyLogin).toHaveBeenCalledOnce()
    expect(response.cookies.get("demo_admin")?.value).toBe("agency-session")
    expect(await response.json()).toMatchObject({ success: true, data: { loggedIn: true, email: "agency@example.test" } })
  })
  it("ID 未設定ではログインを拒否する", async () => {
    vi.stubEnv("DEMO_ADMIN_EMAIL", "")
    await expect(POST(request("owner@example.test"))).rejects.toMatchObject({ status: 503 })
    expect(mocks.adminLogin).not.toHaveBeenCalled()
  })
  it("配布用 URL では運営ログインを拒否する", async () => {
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "")
    await expect(POST(request("owner@example.test"))).rejects.toMatchObject({ status: 403 })
    expect(mocks.adminLogin).not.toHaveBeenCalled()
  })
})
