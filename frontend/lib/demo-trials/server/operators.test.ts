import { beforeEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { memoryKv } from "./kv"
import { adminLogin, additionalAdminLogin, verifyAdminSession, createTrial, verifyPassword, hashPassword, operatorKey, operatorId } from "./service"
import { manageOperator, consumeOperatorLink, listOperators } from "./operators"
let kv = memoryKv()
vi.mock("./kv", async original => ({ ...await original<typeof import("./kv")>(), kvConfigFromEnv: () => ({}), upstashKv: () => kv }))
import { GET, POST } from "@/app/api/demo/admin/operators/route"
import { POST as activate } from "@/app/api/demo/admin/activate/route"
const email = "person@example.test"
const oldPassword = "OldPassword123"
let cookie: string
beforeEach(async () => {
  kv = memoryKv()
  vi.stubEnv("NEXT_PUBLIC_DEMO_MODE", "true"); vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE", "true")
  vi.stubEnv("DEMO_ADMIN_EMAIL", "owner@example.test"); vi.stubEnv("DEMO_OPERATOR_INVITES", "[]")
  vi.stubEnv("DEMO_ADMIN_PASSWORD_RESET_HASH", ""); vi.stubEnv("DEMO_ADMIN_EXTRA_PASSWORD_HASH", "")
  vi.stubEnv("DEMO_PUBLIC_URL", "https://public.example.test"); vi.stubEnv("DEMO_TRIAL_CREDENTIALS_KEY", "e".repeat(64))
  cookie = await adminLogin(kv, "PrimaryTest123", null)
})
async function add(address = email) {
  const issued = await manageOperator(kv, {email: address, action:"invite"}, cookie)
  const [id, token] = issued.fragment!.split(".")
  await consumeOperatorLink(kv, id, token, oldPassword)
  return (await additionalAdminLogin(kv, address, oldPassword, null))!
}
describe("個人別運営の管理", () => {
  it("再設定完了まで旧認証を維持し、完了後も他のアカウント・trialは変えない", async () => {
    const a = await add(); const b = await add("other@example.test")
    await createTrial(kv,{name:"Keep",kind:"DEALER"})
    const primaryBefore = await kv.get("demo:admin"); const trialsBefore = await kv.hgetall("demo:trials")
    const link = await manageOperator(kv,{email,action:"reset"},cookie)
    const [id, token] = link.fragment!.split(".")
    expect(await verifyAdminSession(kv,a)).toBe(true)
    expect(await additionalAdminLogin(kv,email,oldPassword,null)).toBeTruthy()
    await consumeOperatorLink(kv,id,token,"NewPassword123")
    expect(await verifyAdminSession(kv,a)).toBe(false)
    await expect(additionalAdminLogin(kv,email,oldPassword,null)).rejects.toMatchObject({status:401})
    expect(await additionalAdminLogin(kv,email,"NewPassword123",null)).toBeTruthy()
    expect(await verifyAdminSession(kv,b)).toBe(true)
    expect(await verifyAdminSession(kv,cookie)).toBe(true)
    expect(await kv.get("demo:admin")).toBe(primaryBefore); expect(await kv.hgetall("demo:trials")).toEqual(trialsBefore)
    await expect(consumeOperatorLink(kv,id,token,"Overwrite123")).rejects.toMatchObject({status:409})
  })
  it("停止は対象のみ、再開でも旧セッションは復活せず、自分と主要IDは停止不可", async () => {
    const a = await add()
    await expect(manageOperator(kv,{email,action:"disable"},a)).rejects.toMatchObject({status:400})
    await expect(manageOperator(kv,{email:"owner@example.test",action:"reset"},cookie)).rejects.toMatchObject({status:400})
    await manageOperator(kv,{email,action:"disable"},cookie)
    const stopped = JSON.parse((await kv.get(operatorKey(operatorId(email))))!)
    expect(await verifyPassword(oldPassword, stopped.passwordHash)).toBe(false) // 旧版で照合しても拒否
    expect(await verifyAdminSession(kv,a)).toBe(false)
    await expect(additionalAdminLogin(kv,email,oldPassword,null)).rejects.toMatchObject({status:401})
    await manageOperator(kv,{email,action:"enable"},cookie)
    expect(await verifyAdminSession(kv,a)).toBe(false)
    expect(await additionalAdminLogin(kv,email,oldPassword,null)).toBeTruthy()
  })
  it("再発行・期限・競合・重複消費の境界を守る", async () => {
    const first = await manageOperator(kv,{email,action:"invite"},cookie)
    const next = await manageOperator(kv,{email,action:"invite"},cookie)
    const [id, oldToken] = first.fragment!.split("."); const token = next.fragment!.split(".")[1]
    await expect(consumeOperatorLink(kv,id,oldToken,oldPassword)).rejects.toMatchObject({status:401})
    await expect(consumeOperatorLink(kv,id,token,oldPassword,Date.parse(next.expiresAt!))).rejects.toMatchObject({status:401})
    const results = await Promise.allSettled([consumeOperatorLink(kv,id,token,oldPassword),consumeOperatorLink(kv,id,token,"OtherPassword123")])
    expect(results.filter(r=>r.status==="fulfilled")).toHaveLength(1)
    expect(results.filter(r=>r.status==="rejected")).toHaveLength(1)
    expect(JSON.stringify(await listOperators(kv,cookie))).not.toMatch(/passwordHash|signingKey|tokenHash/)
  })
  it("旧8・9文字を引き続き認証し、片方の失敗制限で他アカウントをロックしない", async () => {
    for (const password of ["Short123", "Short1234"]) {
      const id = operatorId(email)
      const key = operatorKey(id); const raw = await kv.get(key)
      const value = JSON.stringify({email,passwordHash:await hashPassword(password),signingKey:"legacy-key"})
      if(raw) await kv.compareAndSet(key,raw,value); else await kv.setIfAbsent(key,value)
      expect(await additionalAdminLogin(kv,` ${email.toUpperCase()} `,password,null)).toBeTruthy()
    }
    const b = await add("other@example.test")
    for(let i=0;i<10;i++) await expect(additionalAdminLogin(kv,email,"bad",null)).rejects.toMatchObject({status:401})
    await expect(additionalAdminLogin(kv,email,"Short1234",null)).rejects.toMatchObject({status:429})
    expect(await verifyAdminSession(kv,b)).toBe(true)
    expect(await additionalAdminLogin(kv,"other@example.test",oldPassword,null)).toBeTruthy()
  })
  it("管理APIは認証・運営ホスト・同一Originを必須とし弱い設定パスワードを拒否", async () => {
    const req = (auth = true, origin = "https://admin.example.test") => new NextRequest("https://admin.example.test/api/demo/admin/operators",{method:"POST",headers:{origin,...auth?{cookie:`demo_admin=${cookie}`}:{}} ,body:JSON.stringify({email,action:"invite"})})
    expect((await POST(req(false))).status).toBe(401)
    expect((await POST(req(true,"https://evil.example.test"))).status).toBe(403)
    const response = await POST(req()); expect(response.status).toBe(200)
    const url = (await response.json()).data.url as string
    const [id,token] = new URL(url).hash.slice(1).split(".")
    expect((await activate(new NextRequest("https://admin.example.test/api/demo/admin/activate",{method:"POST",headers:{origin:"https://admin.example.test"},body:JSON.stringify({id,token,password:"Short1234"})}))).status).toBe(400)
    vi.stubEnv("NEXT_PUBLIC_DEMO_ADMIN_CONSOLE","false")
    expect((await POST(req())).status).toBe(403)
    expect((await GET(new NextRequest("https://admin.example.test/api/demo/admin/operators",{headers:{cookie:`demo_admin=${cookie}`}}))).status).toBe(403)
  })
})
