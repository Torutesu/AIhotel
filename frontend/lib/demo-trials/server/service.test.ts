import { beforeEach, describe, it, expect, vi } from "vitest"

import { DAY_MS } from "../core"
import { memoryKv } from "./kv"
import {
  adminConfigured, adminLogin, createTrial, deleteTrial, listTrials, resetTrialPassword, trialLinkLogin, trialLogin, trialSession,
  updateTrial, verifyAdminSession, trialLoginInfo, hashPassword, guardFailures, recordFailure,
} from "./service"

// デモのトライアルの共有保存（運営用 URL で発行した ID を、配布用 URL や他の端末でも使う）

describe("運営のログイン", () => {
  it("最初のログインでパスワードを登録し、以後はそのパスワードだけ通す", async () => {
    const kv = memoryKv()
    expect(await adminConfigured(kv)).toBe(false)
    await expect(adminLogin(kv, "short", null)).rejects.toThrow("10文字以上")
    expect(await adminConfigured(kv)).toBe(false)

    const cookie = await adminLogin(kv, "operator-pass-1", "192.0.2.1")
    expect(await adminConfigured(kv)).toBe(true)
    expect(await verifyAdminSession(kv, cookie)).toBe(true)
    expect(await verifyAdminSession(kv, cookie.replace(/.$/, (c) => (c === "A" ? "B" : "A")))).toBe(false)
    expect(await verifyAdminSession(kv, cookie, Date.now() + 13 * 3600_000)).toBe(false)

    await expect(adminLogin(kv, "someone-else-pass", "192.0.2.1")).rejects.toThrow("正しくありません")
    expect(await verifyAdminSession(kv, await adminLogin(kv, "operator-pass-1", "192.0.2.1"))).toBe(true)
  })

  it("登録済みの短いパスワードを維持し、セッションの期限境界と改変を拒否する", async () => {
    const now = 1800000000000
    for (const password of ["Short123", "Short1234"]) {
      const kv = memoryKv()
      await kv.setIfAbsent("demo:admin", JSON.stringify({passwordHash: await hashPassword(password), signingKey:"legacy-test-key"}))
      const cookie = await adminLogin(kv, password, null, now)
      expect(await verifyAdminSession(kv,cookie,now + 12 * 3600000 - 1)).toBe(true)
      expect(await verifyAdminSession(kv,cookie,now + 12 * 3600000)).toBe(false)
      expect(await verifyAdminSession(kv,cookie + ".extra",now)).toBe(false)
      expect(await verifyAdminSession(kv,"NaN.invalid",now)).toBe(false)
    }
  })

  it("試行制限は15分の境界で解除される", async () => {
    let time = 1800000000000
    const kv = memoryKv(() => time)
    for (let i = 0; i < 10; i++) await recordFailure(kv, "admin", "192.0.2.9")
    time += 15 * 60 * 1000 - 1
    await expect(guardFailures(kv,"admin","192.0.2.9")).rejects.toMatchObject({status:429})
    time++
    await expect(guardFailures(kv,"admin","192.0.2.9")).resolves.toBeUndefined()
  })

  it("失敗が続いたアクセス元は止める", async () => {
    const kv = memoryKv()
    await adminLogin(kv, "operator-pass-1", null)
    for (let i = 0; i < 10; i++) await expect(adminLogin(kv, "wrong-password", "192.0.2.9")).rejects.toThrow()
    await expect(adminLogin(kv, "operator-pass-1", "192.0.2.9")).rejects.toThrow("しばらく時間をおいて")
    await expect(adminLogin(kv, "operator-pass-1", "192.0.2.10")).resolves.toBeTruthy()
  })
})

describe("トライアル", () => {
  beforeEach(() => {
    vi.stubEnv("DEMO_TRIAL_CREDENTIALS_KEY", "a".repeat(64))
    vi.stubEnv("DEMO_PUBLIC_URL", "https://public.example.test")
  })
  async function setup() {
    const kv = memoryKv()
    await adminLogin(kv, "operator-pass-1", null)
    return kv
  }

  it("発行した ID は別の端末でもログインでき、パスワードを平文保存しない", async () => {
    const kv = await setup()
    const { trial, password } = await createTrial(kv, { name: "○○販売店", kind: "DEALER", days: 30 })
    expect(trial).toMatchObject({ status: "ACTIVE", daysLeft: 30 })
    expect(JSON.stringify(await kv.hgetall("demo:trials"))).not.toContain(password)

    await expect(trialLogin(kv, "unknown@example.com", password, null)).rejects.toThrow("正しくありません")
    await expect(trialLogin(kv, trial.loginEmail!, "wrong", null)).rejects.toThrow("正しくありません")
    const login = await trialLogin(kv, trial.loginEmail!.toUpperCase(), password, null)
    expect(login).toMatchObject({ name: "○○販売店", expiresAt: trial.expiresAt })
    expect((await listTrials(kv))[0].lastLoginAt).not.toBeNull()
    expect(await trialSession(kv, login!.cookie)).toMatchObject({ active: true, name: "○○販売店" })
  })

  it("同時ログインでは lastLoginAt の競合で片方を失敗させない", async () => {
    const kv = await setup()
    const issued = await createTrial(kv, { name: "同時ログイン", kind: "DEALER" })

    const passwordLogins = await Promise.all([
      trialLogin(kv, issued.trial.loginEmail!, issued.password, null),
      trialLogin(kv, issued.trial.loginEmail!, issued.password, null),
    ])
    expect(passwordLogins.every(Boolean)).toBe(true)

    const token = new URL(issued.shareUrl!).pathname.split("/")[3]
    const linkLogins = await Promise.all([
      trialLinkLogin(kv, issued.trial.id, token, null),
      trialLinkLogin(kv, issued.trial.id, token, null),
    ])
    expect(linkLogins).toHaveLength(2)
    expect(linkLogins.every((login) => login.email === issued.trial.loginEmail)).toBe(true)
  })

  it("停止・期限切れ・パスワード再発行・削除でログイン中の端末も使えなくなる", async () => {
    const kv = await setup()
    const { trial, password } = await createTrial(kv, { name: "△△ホテル", kind: "PROSPECT_HOTEL", days: 7 })
    const { cookie } = (await trialLogin(kv, trial.loginEmail!, password, null))!

    await updateTrial(kv, trial.id, { isActive: false })
    expect(await trialSession(kv, cookie)).toMatchObject({ active: false })
    await expect(trialLogin(kv, trial.loginEmail!, password, null)).rejects.toThrow("正しくありません")
    await updateTrial(kv, trial.id, { isActive: true })
    expect(await trialSession(kv, cookie)).toMatchObject({ active: true })

    const later = Date.now() + 8 * DAY_MS
    expect(await trialSession(kv, cookie, later)).toMatchObject({ active: false, message: expect.stringContaining("トライアル期間が終了") })
    await expect(trialLogin(kv, trial.loginEmail!, password, null, later)).rejects.toThrow("トライアル期間が終了")

    const reset = await resetTrialPassword(kv, trial.id)
    expect(await trialSession(kv, cookie)).toMatchObject({ active: false })
    await expect(trialLogin(kv, trial.loginEmail!, password, null)).rejects.toThrow()
    const again = (await trialLogin(kv, trial.loginEmail!, reset.password, null))!

    await deleteTrial(kv, trial.id)
    expect(await trialSession(kv, again.cookie)).toMatchObject({ active: false })
    expect(await listTrials(kv)).toHaveLength(0)
  })

  it("個別URLと暗号化パスワードを再取得でき、一覧には秘密を含めない", async () => {
    const kv = await setup()
    const first = await createTrial(kv, { name: "A", kind: "DEALER" })
    const second = await createTrial(kv, { name: "B", kind: "PROSPECT_HOTEL" })
    expect(first.loginUrl).not.toEqual(second.loginUrl)
    expect(new URL(first.loginUrl!).origin).toBe("https://public.example.test")
    expect(new URL(first.loginUrl!).searchParams.get("trial")).toBe(first.trial.id)
    expect(await trialLoginInfo(kv, first.trial.id)).toEqual(first)
    expect((await listTrials(kv))[0]).not.toHaveProperty("encryptedPassword")
    expect((await listTrials(kv))[0]).not.toHaveProperty("secret")
    const login = await trialLogin(kv, "", first.password, null, Date.now(), first.trial.id)
    expect(login?.email).toBe(first.trial.loginEmail)
    await expect(trialLogin(kv, "", first.password, null, Date.now(), second.trial.id)).rejects.toThrow()
    expect(await trialSession(kv, login!.cookie, Date.now(), second.trial.id)).toMatchObject({ active: false })
    expect(await trialSession(kv, login!.cookie, Date.now(), first.trial.id)).toMatchObject({ active: true })
    const reset = await resetTrialPassword(kv, first.trial.id)
    expect((await trialLoginInfo(kv, first.trial.id)).password).toBe(reset.password)
    expect(await trialSession(kv, login!.cookie)).toMatchObject({ active: false })
  })

  it("旧データは勝手に再発行せず、暗号化設定なしでは新規保存しない", async () => {
    const kv = await setup()
    const issued = await createTrial(kv, { name: "Legacy", kind: "DEALER" })
    const record = JSON.parse((await kv.hgetall("demo:trials"))[issued.trial.id])
    delete record.encryptedPassword
    await kv.hset("demo:trials", issued.trial.id, JSON.stringify(record))
    expect((await trialLoginInfo(kv, issued.trial.id)).password).toBeNull()
    expect(await trialLogin(kv, "", issued.password, null, Date.now(), issued.trial.id)).toBeTruthy()
    const before = await kv.hgetall("demo:trials")
    vi.stubEnv("DEMO_TRIAL_CREDENTIALS_KEY", "")
    await expect(createTrial(kv, { name: "No key", kind: "DEALER" })).rejects.toMatchObject({ status: 503 })
    await expect(resetTrialPassword(kv, issued.trial.id)).rejects.toMatchObject({ status: 503 })
    expect(await kv.hgetall("demo:trials")).toEqual(before)
  })

  it("運営のパスワード再設定では運営セッションだけ失効しトライアルは維持する", async () => {
    const kv = await setup()
    const oldAdminCookie = await adminLogin(kv, "operator-pass-1", null)
    const issued = await createTrial(kv, { name: "Customer", kind: "DEALER" })
    const trial = await trialLogin(kv, "", issued.password, null, Date.now(), issued.trial.id)
    const before = await kv.hgetall("demo:trials")
    const admin = JSON.parse((await kv.get("demo:admin"))!)
    // 運用時はRedisのCASで置換する。memoryKvのセットアップだけ削除＋登録。
    await kv.del("demo:admin")
    await kv.setIfAbsent("demo:admin", JSON.stringify({ ...admin, passwordHash: await hashPassword("new-test-password"), adminSigningKey: "rotated-test-key" }))
    expect(await verifyAdminSession(kv, oldAdminCookie)).toBe(false)
    await expect(adminLogin(kv, "operator-pass-1", null)).rejects.toThrow()
    expect(await verifyAdminSession(kv, await adminLogin(kv, "new-test-password", null))).toBe(true)
    expect(await trialSession(kv, trial!.cookie)).toMatchObject({ active: true })
    expect(await kv.hgetall("demo:trials")).toEqual(before)
    expect((await trialLoginInfo(kv, issued.trial.id)).password).toBe(issued.password)
  })

  it("運用設定からの再設定は新パスワードでのみ一度適用され、トライアルを維持する", async () => {
    const kv = await setup()
    const oldCookie = await adminLogin(kv, "operator-pass-1", null)
    const issued = await createTrial(kv, { name: "Keep", kind: "DEALER" })
    const trial = await trialLogin(kv, "", issued.password, null, Date.now(), issued.trial.id)
    const before = await kv.hgetall("demo:trials")
    const original = await kv.get("demo:admin")
    vi.stubEnv("DEMO_ADMIN_PASSWORD_RESET_HASH", await hashPassword("new-test-owner-pass"))
    expect(await verifyAdminSession(kv, oldCookie)).toBe(true)
    expect(await adminLogin(kv, "operator-pass-1", null)).toBeTruthy()
    expect(await kv.get("demo:admin")).toBe(original)
    const cookie = await adminLogin(kv, "new-test-owner-pass", null)
    expect(await verifyAdminSession(kv, cookie)).toBe(true)
    expect(await trialSession(kv, trial!.cookie)).toMatchObject({ active: true })
    expect(await kv.hgetall("demo:trials")).toEqual(before)
    const applied = await kv.get("demo:admin")
    await adminLogin(kv, "new-test-owner-pass", null)
    expect(await kv.get("demo:admin")).toBe(applied)
    vi.stubEnv("DEMO_ADMIN_PASSWORD_RESET_HASH", "")
    expect(await verifyAdminSession(kv, oldCookie)).toBe(false)
    expect(await verifyAdminSession(kv, cookie)).toBe(true)
    await expect(adminLogin(kv, "operator-pass-1", null)).rejects.toThrow()
    expect(await adminLogin(kv, "new-test-owner-pass", null)).toBeTruthy()
  })

  it("再設定の構成不備や同時更新時は認証情報を上書きしない", async () => {
    const kv = await setup()
    const original = await kv.get("demo:admin")
    vi.stubEnv("DEMO_ADMIN_PASSWORD_RESET_HASH", "not-a-hash")
    expect(await adminLogin(kv, "operator-pass-1", null)).toBeTruthy()
    await expect(adminLogin(kv, "unknown-password", null)).rejects.toMatchObject({ status: 503 })
    vi.stubEnv("DEMO_ADMIN_PASSWORD_RESET_HASH", await hashPassword("new-test-owner-pass"))
    vi.spyOn(kv, "compareAndSet").mockResolvedValue(false)
    await expect(adminLogin(kv, "new-test-owner-pass", null)).rejects.toMatchObject({ status: 409 })
    expect(await kv.get("demo:admin")).toBe(original)
  })

  it("運営の追加パスワードは既存パスワード・セッション・トライアルを上書きしない", async () => {
    const kv = await setup()
    const originalCookie = await adminLogin(kv, "operator-pass-1", null)
    const issued = await createTrial(kv, { name: "Unchanged", kind: "DEALER" })
    const trial = await trialLogin(kv, "", issued.password, null, Date.now(), issued.trial.id)
    const before = await kv.get("demo:admin")
    const trialsBefore = await kv.hgetall("demo:trials")
    vi.stubEnv("DEMO_ADMIN_EXTRA_PASSWORD_HASH", await hashPassword("ExtraTest1234"))
    const extraCookie = await adminLogin(kv, "ExtraTest1234", null)
    expect(await verifyAdminSession(kv, extraCookie)).toBe(true)
    expect(await verifyAdminSession(kv, originalCookie)).toBe(true)
    expect(await adminLogin(kv, "operator-pass-1", null)).toBeTruthy()
    expect(await kv.get("demo:admin")).toBe(before)
    expect(await kv.hgetall("demo:trials")).toEqual(trialsBefore)
    expect(await trialSession(kv, trial!.cookie)).toMatchObject({ active: true })
    await expect(adminLogin(kv, "wrong-password", null)).rejects.toThrow()
    expect(await verifyAdminSession(kv, extraCookie + "x")).toBe(false)
    expect(await verifyAdminSession(kv, extraCookie, Date.now() + 13 * 3600000)).toBe(false)
    vi.stubEnv("DEMO_ADMIN_EXTRA_PASSWORD_HASH", "")
    expect(await verifyAdminSession(kv, extraCookie)).toBe(false)
    expect(await verifyAdminSession(kv, originalCookie)).toBe(true)
  })

  it("追加パスワードで入っても、保留中の再設定や別運営の登録を消さない", async () => {
    const kv = await setup()
    vi.stubEnv("DEMO_ADMIN_EXTRA_PASSWORD_HASH", await hashPassword("ExtraTest1234"))
    vi.stubEnv("DEMO_ADMIN_PASSWORD_RESET_HASH", await hashPassword("RecoveryTest1234"))
    const before = await kv.get("demo:admin")
    const extraCookie = await adminLogin(kv, "ExtraTest1234", null)
    expect(await kv.get("demo:admin")).toBe(before)
    expect(await verifyAdminSession(kv, extraCookie)).toBe(true)
    const recoveryCookie = await adminLogin(kv, "RecoveryTest1234", null)
    expect(await verifyAdminSession(kv, recoveryCookie)).toBe(true)
    expect(await verifyAdminSession(kv, extraCookie)).toBe(true)
    expect(await adminLogin(kv, "ExtraTest1234", null)).toBeTruthy()
  })

  it("期限は今日から90日まで", async () => {
    const kv = await setup()
    await expect(createTrial(kv, { name: "A", kind: "DEALER", days: 91 })).rejects.toThrow("90日以内")
    const { trial } = await createTrial(kv, { name: "A", kind: "DEALER", days: 30 })
    await expect(updateTrial(kv, trial.id, { extendDays: 61 })).rejects.toThrow("90日以内")
    expect((await updateTrial(kv, trial.id, { extendDays: 60 })).daysLeft).toBe(90)
  })

  it("同じログインIDの同時作成は1件だけにする", async () => {
    const kv = await setup()
    const input = { name: "Race", kind: "DEALER" as const, loginEmail: "same@example.com" }
    const originalWrite = kv.hsetIfEquals.bind(kv)
    let entered!: () => void
    let release!: () => void
    const writing = new Promise<void>((resolve) => { entered = resolve })
    const gate = new Promise<void>((resolve) => { release = resolve })
    const writeSpy = vi.spyOn(kv, "hsetIfEquals")
    writeSpy.mockImplementationOnce((async (...args: Parameters<typeof originalWrite>) => {
      entered()
      await gate
      return originalWrite(...args)
    }) as never)

    try {
      const firstCreating = createTrial(kv, input)
      await writing
      const secondCreating = createTrial(kv, input)
      release()
      await firstCreating
      await expect(secondCreating).rejects.toMatchObject({ status: 409 })
      expect((await listTrials(kv)).filter((trial) => trial.loginEmail === "same@example.com")).toHaveLength(1)
    } finally {
      release()
      writeSpy.mockRestore()
    }
  })
})
