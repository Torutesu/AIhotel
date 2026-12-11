import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { DemoTrialError } from "@/lib/demo-trials/core"

const mocks = vi.hoisted(() => ({
  adminLogin: vi.fn(async () => "test-session"),
  agencyLogin: vi.fn(),
  operationsSession: vi.fn(async () => ({ id: "platform", role: "PLATFORM_ADMIN" as const, name: "全体管理者", email: "owner@example.test" })),
}))
vi.mock("./service", () => ({ ADMIN_SESSION_SECONDS: 3600, adminLogin: mocks.adminLogin, additionalAdminLogin: async () => null }))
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
    mocks.agencyLogin.mockReset()
    mocks.agencyLogin.mockRejectedValue(new DemoTrialError(401, "invalid"))
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
    vi.stubEnv("DEMO_ADMIN_EMAIL", "owner@example.test")
  })
  it("設定された ID と一致したときだけパスワード認証する", async () => {
    const response = await POST(request(" OWNER@example.test "))
    expect(mocks.adminLogin).toHaveBeenCalledOnce()
    expect(await response.json()).toEqual({ success: true, data: { loggedIn: true, email: "owner@example.test", identity: { id: "platform", role: "PLATFORM_ADMIN", name: "全体管理者", email: "owner@example.test" } } })
    expect(response.cookies.get("demo_admin")?.value).toBe("test-session")
  })
  it("別の ID では認証も Cookie 発行もしない", async () => {
    const response = await POST(request("visitor@example.test"))
    expect(mocks.adminLogin).not.toHaveBeenCalled()
    expect(response.cookies.get("demo_admin")).toBeUndefined()
    expect(await response.json()).toEqual({ success: true, data: { loggedIn: false } })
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
