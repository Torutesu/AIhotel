import { beforeEach, expect, it, vi } from "vitest"
import { memoryKv } from "./kv"
import { adminLogin, createTrial, deleteTrial, resetTrialPassword, trialLinkLogin, trialLoginInfo, trialSession, updateTrial, verifyAdminSession } from "./service"

beforeEach(() => {
  vi.stubEnv("DEMO_TRIAL_CREDENTIALS_KEY", "a".repeat(64))
  vi.stubEnv("DEMO_PUBLIC_URL", "https://public.example.test")
})
const token = (url: string) => new URL(url).pathname.split("/").at(-1)!

it("署名リンクは複数端末から使えるが、別トライアルや運営には使えない", async () => {
  const kv = memoryKv()
  const admin = await adminLogin(kv, "OperatorTest1234", null)
  const issued = await createTrial(kv, { name: "共有用", kind: "DEALER", days: 30 })
  const second = await createTrial(kv, { name: "別ホテル", kind: "PROSPECT_HOTEL", days: 30 })
  const access = token(issued.shareUrl!)
  expect(issued.shareUrl).not.toContain(issued.password)
  expect((await trialLoginInfo(kv, issued.trial.id)).shareUrl).toBe(issued.shareUrl)
  for (const ip of ["192.0.2.1", "192.0.2.2"]) {
    const login = await trialLinkLogin(kv, issued.trial.id, access, ip)
    expect(await trialSession(kv, login.cookie)).toMatchObject({ active: true })
    expect(await verifyAdminSession(kv, login.cookie)).toBe(false)
  }
  expect(await verifyAdminSession(kv, admin)).toBe(true)
  await expect(trialLinkLogin(kv, second.trial.id, access, null)).rejects.toThrow()
  await expect(trialLinkLogin(kv, issued.trial.id, access + "x", null)).rejects.toThrow()
  await expect(trialLinkLogin(kv, issued.trial.id, access, null, Date.parse(issued.trial.expiresAt))).rejects.toThrow()
})

it("停止・再発行・削除で旧リンクを止め、期限延長でも旧リンクの期限を延ばさない", async () => {
  const kv = memoryKv()
  await adminLogin(kv, "OperatorTest1234", null)
  const issued = await createTrial(kv, { name: "期限テスト", kind: "DEALER", days: 1 })
  const access = token(issued.shareUrl!)
  const login = await trialLinkLogin(kv, issued.trial.id, access, null)
  await updateTrial(kv, issued.trial.id, { isActive: false })
  await expect(trialLinkLogin(kv, issued.trial.id, access, null)).rejects.toThrow()
  expect((await trialSession(kv, login.cookie)).active).toBe(false)
  await updateTrial(kv, issued.trial.id, { isActive: true, extendDays: 1 })
  await expect(trialLinkLogin(kv, issued.trial.id, access, null, Date.parse(issued.trial.expiresAt))).rejects.toThrow()
  const reissued = await resetTrialPassword(kv, issued.trial.id)
  await expect(trialLinkLogin(kv, issued.trial.id, access, null)).rejects.toThrow()
  expect((await trialSession(kv, login.cookie)).active).toBe(false)
  await expect(trialLinkLogin(kv, issued.trial.id, token(reissued.shareUrl!), null)).resolves.toBeTruthy()
  await deleteTrial(kv, issued.trial.id)
  await expect(trialLinkLogin(kv, issued.trial.id, token(reissued.shareUrl!), null)).rejects.toThrow()
})
