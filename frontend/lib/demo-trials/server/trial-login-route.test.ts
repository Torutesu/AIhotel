import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

import { LOGIN_FAILED_MESSAGE } from "../core"
import { memoryKv } from "./kv"

let kv = memoryKv()
vi.mock("./kv", async original => ({ ...await original<typeof import("./kv")>(), kvConfigFromEnv: () => ({}), upstashKv: () => kv }))
import { POST } from "@/app/api/demo/trial-session/route"
import { POST as adminSessionPOST } from "@/app/api/demo/admin/session/route"
import { adminLogin, createTrial } from "./service"

function request(body: unknown, path = "/api/demo/trial-session") {
  return new NextRequest(`https://demo.example.test${path}`, { method: "POST", body: JSON.stringify(body) })
}

beforeEach(() => {
  kv = memoryKv()
  vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true")
  vi.stubEnv("DEMO_TRIAL_CREDENTIALS_KEY", "c".repeat(64))
  vi.stubEnv("DEMO_PUBLIC_URL", "https://public.example.test")
  vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
  vi.stubEnv("DEMO_ADMIN_EMAIL", "owner@example.test")
})

describe("トライアルログインの応答", () => {
  it("存在しないアカウントと誤ったパスワードを同じ401にする", async () => {
    await adminLogin(kv, "operator-test-password", null)
    const issued = await createTrial(kv, { name: "Customer", kind: "DEALER" })

    const unknown = await POST(request({ email: "unknown@example.test", password: issued.password }))
    const wrongPassword = await POST(request({ email: issued.trial.loginEmail, password: "wrong-password" }))

    expect(unknown.status).toBe(401)
    expect(wrongPassword.status).toBe(401)
    expect(await unknown.json()).toEqual({ success: false, error: LOGIN_FAILED_MESSAGE })
    expect(await wrongPassword.json()).toEqual({ success: false, error: LOGIN_FAILED_MESSAGE })
    expect(unknown.cookies.get("demo_trial")).toBeUndefined()
    expect(wrongPassword.cookies.get("demo_trial")).toBeUndefined()
  })

  it("存在しない運営アカウントと誤ったパスワードを同じ401にする", async () => {
    await adminLogin(kv, "operator-test-password", null)

    const unknown = await adminSessionPOST(request({ email: "visitor@example.test", password: "wrong-password" }, "/api/demo/admin/session"))
    const wrongPassword = await adminSessionPOST(request({ email: "owner@example.test", password: "wrong-password" }, "/api/demo/admin/session"))

    expect(unknown.status).toBe(401)
    expect(wrongPassword.status).toBe(401)
    expect(await unknown.json()).toEqual({ success: false, error: LOGIN_FAILED_MESSAGE })
    expect(await wrongPassword.json()).toEqual({ success: false, error: LOGIN_FAILED_MESSAGE })
    expect(unknown.cookies.get("demo_admin")).toBeUndefined()
    expect(wrongPassword.cookies.get("demo_admin")).toBeUndefined()
  })
})
