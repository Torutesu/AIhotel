import { createHash } from "node:crypto"
import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { memoryKv } from "./kv"
import { activateAdditionalAdmin, additionalAdminLogin, adminLogin, verifyAdminSession, createTrial, trialLogin, trialSession, hashPassword } from "./service"

let kv = memoryKv()
vi.mock("./kv", async original => ({ ...await original<typeof import("./kv")>(), kvConfigFromEnv: () => ({}), upstashKv: () => kv }))
import { POST as activate } from "@/app/api/demo/admin/activate/route"
import { POST as login } from "@/app/api/demo/admin/session/route"
const email = "second@example.test"
const id = createHash("sha256").update(email).digest("hex")
const token = "a".repeat(64)
const hash = createHash("sha256").update(token).digest("hex")
function request(body: unknown, origin = "https://admin.example.test") {
  return new NextRequest("https://admin.example.test/api/demo/admin/activate", { method: "POST", headers: { origin }, body: JSON.stringify(body) })
}
beforeEach(() => {
  kv = memoryKv()
  vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true")
  vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
  vi.stubEnv("DEMO_ADMIN_EMAIL", "primary@example.test")
  vi.stubEnv("DEMO_TRIAL_CREDENTIALS_KEY", "c".repeat(64))
  vi.stubEnv("DEMO_PUBLIC_URL", "https://public.example.test")
  vi.stubEnv("DEMO_OPERATOR_INVITES", JSON.stringify([{ email, tokenHash: hash, expiresAt: new Date(Date.now() + 3600000).toISOString() }]))
})
describe("独立した追加運営アカウント", () => {
  it("既存の認証情報・セッション・トライアルを変えず、新旧両方で運営操作できる", async () => {
    const primaryCookie = await adminLogin(kv, "primary-test-password", null)
    const issued = await createTrial(kv, { name: "Customer", kind: "DEALER" })
    const trial = await trialLogin(kv, "", issued.password, null, Date.now(), issued.trial.id)
    const primaryBefore = await kv.get("demo:admin")
    const trialsBefore = await kv.hgetall("demo:trials")
    const response = await activate(request({ id, token, password: "SecondTest1234!" }))
    expect(response.status).toBe(200)
    expect(await kv.get("demo:admin")).toBe(primaryBefore)
    expect(await kv.hgetall("demo:trials")).toEqual(trialsBefore)
    expect(await verifyAdminSession(kv, primaryCookie)).toBe(true)
    expect(await trialSession(kv, trial!.cookie)).toMatchObject({ active: true })
    expect(await adminLogin(kv, "primary-test-password", null)).toBeTruthy()
    const second = await login(new NextRequest("https://admin.example.test/api/demo/admin/session", { method: "POST", body: JSON.stringify({ email: email.toUpperCase(), password: "SecondTest1234!" }) }))
    const cookie = second.cookies.get("demo_admin")!.value
    expect(await verifyAdminSession(kv, cookie)).toBe(true)
    vi.stubEnv("DEMO_ADMIN_EXTRA_PASSWORD_HASH", await hashPassword("ExtraTest1234"))
    const extraCookie = await adminLogin(kv, "ExtraTest1234", null)
    expect(await verifyAdminSession(kv, extraCookie)).toBe(true)
    expect(await verifyAdminSession(kv, cookie)).toBe(true)
    expect(await verifyAdminSession(kv, primaryCookie)).toBe(true)
    expect(await kv.get("demo:admin")).toBe(primaryBefore)
    expect(await verifyAdminSession(kv, cookie + "x")).toBe(false)
    expect(await verifyAdminSession(kv, cookie, Date.now() + 13 * 3600000)).toBe(false)
    expect(JSON.stringify(await kv.get(`demo:operator:${id}`))).not.toContain("SecondTest1234!")
    const secondBefore = await kv.get(`demo:operator:${id}`)
    expect((await activate(request({ id, token, password: "Overwrite1234!" }))).status).toBe(409)
    expect(await kv.get(`demo:operator:${id}`)).toBe(secondBefore)
  })
  it("招待不一致・期限切れ・弱いパスワード・配布URL・別Originを拒否する", async () => {
    expect((await activate(request({ id, token: "b".repeat(64), password: "SecondTest1234!" }))).status).toBe(401)
    expect((await activate(request({ id, token, password: "Short1" }))).status).toBe(400)
    expect((await activate(request({ id, token, password: "NoSymbol1234" }))).status).toBe(400) // 記号が無い
    expect((await activate(request({ id, token, password: "SecondTest1234!" }, "https://evil.example.test"))).status).toBe(403)
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "false")
    expect((await activate(request({ id, token, password: "SecondTest1234!" }))).status).toBe(403)
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
    vi.stubEnv("DEMO_OPERATOR_INVITES", JSON.stringify([{ email, tokenHash: hash, expiresAt: new Date(0).toISOString() }]))
    expect((await activate(request({ id, token, password: "SecondTest1234!" }))).status).toBe(401)
    expect(await kv.get(`demo:operator:${id}`)).toBeNull()
  })
  it("既存の運営IDは招待経由で上書きできず、追加IDの認証失敗は既存アカウントをロックしない", async () => {
    await adminLogin(kv, "primary-test-password", null)
    await activateAdditionalAdmin(kv, id, token, "SecondTest1234!", null)
    for (let i=0; i<10; i++) await expect(additionalAdminLogin(kv, email, "wrong", null)).rejects.toThrow()
    await expect(additionalAdminLogin(kv, email, "SecondTest1234!", null)).rejects.toMatchObject({ status: 429 })
    expect(await adminLogin(kv, "primary-test-password", null)).toBeTruthy()
    vi.stubEnv("DEMO_ADMIN_EMAIL", email)
    await expect(activateAdditionalAdmin(kv, id, token, "Overwrite1234!", null)).rejects.toMatchObject({ status: 401 })
  })
})
