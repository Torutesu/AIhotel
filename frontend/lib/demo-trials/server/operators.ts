import { createHash, randomUUID, randomBytes, timingSafeEqual } from "node:crypto"
import { authAudit } from "./audit"
import { DemoTrialError } from "../core"
import type { DemoKv } from "./kv"
import { guardFailures, recordFailure, hashPassword, operatorId, operatorKey, type AdditionalAdminRecord } from "./service"
import { agencyEmailExists } from "./operations"

const INDEX = "demo:operators:index"
const TTL = 60 * 60 * 1000
export type OperatorAction = "invite" | "reset" | "disable" | "enable"
export interface OperatorSummary { email: string; active: boolean; configured: boolean; self: boolean; primary: boolean }
function primaryEmail() { return process.env.DEMO_ADMIN_EMAIL?.trim().toLowerCase() }

export async function listOperators(kv: DemoKv, cookie: string): Promise<OperatorSummary[]> {
  const index = await kv.hgetall(INDEX)
  // 旧環境変数の招待から作られたアカウントも、移行や書き換えなしで表示する。
  const legacy = JSON.parse(process.env.DEMO_OPERATOR_INVITES ?? "[]") as Array<{email: string}>
  const emails = [...new Set([...Object.values(index), ...legacy.map(i => i.email)])]
  const rows: OperatorSummary[] = []
  for (const email of emails) {
    const id = operatorId(email)
    const raw = await kv.get(operatorKey(id))
    if (!raw) continue
    const record = JSON.parse(raw) as AdditionalAdminRecord
    rows.push({ email: record.email, active: !record.disabled, configured: Boolean(record.passwordHash || record.suspendedPasswordHash), self: cookie.startsWith(`op.${id}.`), primary: false })
  }
  if (primaryEmail()) rows.unshift({ email: primaryEmail()!, active: true, configured: true, self: !cookie.startsWith("op."), primary: true })
  return rows
}

/** 登録・再設定リンクだけを発行。新パスワードの登録完了まで既存認証は変更しない。 */
export async function manageOperator(kv: DemoKv, input: {email: string; action: OperatorAction}, cookie: string, now = Date.now()) {
  const email = input.email.trim().toLowerCase()
  if (email === primaryEmail()) throw new DemoTrialError(400, "既存の主要アカウントはこの画面から変更できません。個人別アカウントを追加してください")
  if (input.action !== "disable" && await agencyEmailExists(kv, email)) throw new DemoTrialError(400, "代理店と同じメールアドレスは運営アカウントに使えません")
  const id = operatorId(email)
  const key = operatorKey(id)
  const raw = await kv.get(key)
  const record = raw ? JSON.parse(raw) as AdditionalAdminRecord : null
  if (input.action === "disable" && cookie.startsWith(`op.${id}.`)) throw new DemoTrialError(400, "利用中の自分のアカウントは停止できません")
  if (input.action === "disable" || input.action === "enable") {
    if (!record || !(record.passwordHash || record.suspendedPasswordHash)) throw new DemoTrialError(404, "設定済みのアカウントが見つかりません")
    const hash = record.passwordHash || record.suspendedPasswordHash!
    // 旧版へ切り戻しても停止中のアカウントを認証させない。
    const next = { ...record, disabled: input.action === "disable", passwordHash: input.action === "disable" ? "" : hash, suspendedPasswordHash: input.action === "disable" ? hash : undefined, signingKey: randomBytes(32).toString("hex"), pending: undefined }
    if (!await kv.compareAndSet(key, raw!, JSON.stringify(next))) throw new DemoTrialError(409, "アカウントが更新されました。一覧を更新してください")
    authAudit({ requestId: randomUUID(), operation: "operators", action: input.action, subjectId: id, status: 200, reason: "success" })
    return { email, expiresAt: null, fragment: null }
  }
  if (input.action === "invite" && (record?.passwordHash || record?.suspendedPasswordHash)) throw new DemoTrialError(409, "登録済みです。必要なら再設定リンクを発行してください")
  if (input.action === "reset" && !(record?.passwordHash || record?.suspendedPasswordHash)) throw new DemoTrialError(404, "設定済みのアカウントが見つかりません")
  if (input.action === "reset" && record?.disabled) throw new DemoTrialError(400, "停止中です。先に利用を再開してください")
  const token = randomBytes(32).toString("hex")
  const expiresAt = new Date(now + TTL).toISOString()
  const next: AdditionalAdminRecord = { ...(record ?? { email, passwordHash: "", signingKey: randomBytes(32).toString("hex"), disabled: true }), pending: { tokenHash: createHash("sha256").update(token).digest("hex"), expiresAt, kind: input.action } }
  // 一覧への登録失敗では認証データを変えない。インデックスだけの残存は一覧で無視する。
  await kv.hset(INDEX, id, email)
  const saved = raw ? await kv.compareAndSet(key, raw, JSON.stringify(next)) : await kv.setIfAbsent(key, JSON.stringify(next))
  if (!saved) throw new DemoTrialError(409, "アカウントが更新されました。もう一度お試しください")
  authAudit({ requestId: randomUUID(), operation: "operators", action: input.action, subjectId: id, status: 200, reason: "success" })
  return { email, expiresAt, fragment: `${id}.${token}` }
}

export async function consumeOperatorLink(kv: DemoKv, id: string, token: string, password: string, now = Date.now(), ip: string | null = null): Promise<{email: string} | null> {
  await guardFailures(kv, `operator-activate:${id}`, ip)
  const key = operatorKey(id)
  const raw = await kv.get(key)
  if (!raw) return null // 旧招待の互換経路へ
  const record = JSON.parse(raw) as AdditionalAdminRecord
  const pending = record.pending
  if (!pending) throw new DemoTrialError(409, "設定済み、またはリンクが失効しています。ログインするか新しいリンクを依頼してください")
  const actual = createHash("sha256").update(token).digest()
  const expected = Buffer.from(pending.tokenHash, "hex")
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected) || Date.parse(pending.expiresAt) <= now || !Number.isFinite(Date.parse(pending.expiresAt))) { await recordFailure(kv, `operator-activate:${id}`, ip); throw new DemoTrialError(401, "リンクが無効または期限切れです") }
  if (await agencyEmailExists(kv, record.email)) throw new DemoTrialError(400, "代理店と同じメールアドレスは運営アカウントに使えません")
  const next: AdditionalAdminRecord = { ...record, passwordHash: await hashPassword(password), signingKey: randomBytes(32).toString("hex"), disabled: false, pending: undefined }
  if (!await kv.compareAndSet(key, raw, JSON.stringify(next))) throw new DemoTrialError(409, "このリンクは使用済み、または更新されています")
  authAudit({ requestId: randomUUID(), operation: "activate", action: pending.kind === "reset" ? "reset_completed" : "invite_completed", subjectId: id, status: 200, reason: "success" })
  return { email: record.email }
}
