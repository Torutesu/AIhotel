// デモのトライアルの共有保存（サーバー専用）。app/api/demo/ のルートから呼ぶ。
//
// - 運営のパスワード: 運営用 URL で最初にログインしたときのパスワードを登録する（環境変数の設定は要らない）。
//   ハッシュだけを保存する。再設定は運用環境で passwordHash と adminSigningKey を置換し、signingKey を維持する
// - トライアルのパスワード: 認証用ハッシュと、運営の再表示用の暗号文を保存する
// - ログインの状態: 署名した Cookie で持つ。署名の鍵は運営の初回登録のときに作って保存する
// - ログインの失敗が続いたアクセス元は15分止める

import { createHash, createHmac, randomUUID, randomBytes, scrypt as scryptCallback, timingSafeEqual } from "node:crypto"
import { promisify } from "node:util"

import type { CreateTrialRequest, TrialCredentials, TrialLoginInfo, TrialSummary, UpdateTrialRequest } from "@shared/types"
import type { OperationsIdentity } from "@/lib/operations-types"
import {
  DemoTrialError, LOGIN_FAILED_MESSAGE, applyTrialUpdate, assertCanLogin, newTrialRecord, randomPassword, sortTrials,
  summarize, type DemoTrialRecord,
} from "../core"
import { authAudit } from "./audit"
import type { DemoKv } from "./kv"
import { encryptTrialPassword, decryptTrialPassword, trialLoginUrl } from "./credentials"
import { rankApprovalIndexKey } from "./rank-approval-keys"

const scrypt = promisify(scryptCallback) as (password: string, salt: Buffer, keylen: number) => Promise<Buffer>

const KEY_ADMIN = "demo:admin"
const KEY_TRIALS = "demo:trials"
const KEY_TRIAL_CREATE_LOCK = "demo:trials:create-lock"
const TRIAL_CREATE_LOCK_MS = 10_000
const TRIAL_CREATE_LOCK_WAIT_MS = 1_000
const TRIAL_CREATE_LOCK_RETRY_MS = 25
const FAIL_LIMIT = 10
const FAIL_WINDOW_SECONDS = 15 * 60
export const ADMIN_SESSION_SECONDS = 12 * 60 * 60
export const TRIAL_SESSION_SECONDS = 30 * 24 * 60 * 60
export const ADMIN_PASSWORD_MIN_LENGTH = 10

interface AdminRecord {
  passwordHash: string
  /** Cookie の署名鍵 */
  signingKey: string
  /** 運営の再設定時にだけ更新。トライアル用の署名鍵は維持する */
  adminSigningKey?: string
  passwordResetId?: string
}

// ---- パスワードと署名 ----

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16)
  const hash = await scrypt(password, salt, 32)
  return `s1$${salt.toString("hex")}$${hash.toString("hex")}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [version, saltHex, hashHex] = stored.split("$")
  if (version !== "s1" || !saltHex || !hashHex) return false
  const expected = Buffer.from(hashHex, "hex")
  const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length)
  return timingSafeEqual(actual, expected)
}

// アカウントが無いときも同じ scrypt の仕事をするためのダミー。
// 実際のパスワードではなく、照合の計算量だけをそろえる固定値
const MISSING_ACCOUNT_PASSWORD_HASH = `s1$${"0".repeat(32)}$${"0".repeat(64)}`

function sign(key: string, payload: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url")
}

function sameSignature(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

// ---- 保存の読み書き ----

async function readAdmin(kv: DemoKv): Promise<AdminRecord | null> {
  const raw = await kv.get(KEY_ADMIN)
  return raw ? (JSON.parse(raw) as AdminRecord) : null
}

async function readTrialEntries(kv: DemoKv): Promise<{ raw: string; record: DemoTrialRecord }[]> {
  return Object.values(await kv.hgetall(KEY_TRIALS)).map((raw) => ({ raw, record: JSON.parse(raw) as DemoTrialRecord }))
}

async function readTrials(kv: DemoKv): Promise<DemoTrialRecord[]> {
  return (await readTrialEntries(kv)).map(({ record }) => record)
}

async function readTrialEntry(kv: DemoKv, id: string, actor?: OperationsIdentity): Promise<{ raw: string; record: DemoTrialRecord }> {
  const entry = (await readTrialEntries(kv)).find(({ record }) => record.id === id)
  if (!entry || (actor?.role === "AGENCY" && entry.record.agencyId !== actor.id)) throw new DemoTrialError(404, "トライアルが見つかりません")
  return entry
}

async function findTrial(kv: DemoKv, id: string, actor?: OperationsIdentity): Promise<DemoTrialRecord> {
  return (await readTrialEntry(kv, id, actor)).record
}

async function writeTrialCas(kv: DemoKv, raw: string, record: DemoTrialRecord) {
  if (!(await kv.hashCompareAndSet(KEY_TRIALS, record.id, raw, JSON.stringify(record)))) {
    throw new DemoTrialError(409, "トライアルが更新されました。最新の状態を確認してから再操作してください")
  }
}

function isTrialWriteConflict(err: unknown): err is DemoTrialError {
  return err instanceof DemoTrialError && err.status === 409
}

const LOGIN_WRITE_RETRY_COUNT = 2
type TrialLoginSuccess = { email: string; name: string; expiresAt: string; cookie: string }

export async function guardFailures(kv: DemoKv, scope: string, ip: string | null) {
  const count = Number((await kv.get(`demo:fail:${scope}:${ip ?? "unknown"}`)) ?? 0)
  if (count >= FAIL_LIMIT) {
    throw new DemoTrialError(429, "ログインの失敗が続いたため、しばらく時間をおいてからお試しください")
  }
}

export async function recordFailure(kv: DemoKv, scope: string, ip: string | null) {
  await kv.incrWithTtl(`demo:fail:${scope}:${ip ?? "unknown"}`, FAIL_WINDOW_SECONDS)
}

/** Vercelの運用担当者だけが設定する一度限りの再設定ハッシュ。平文は設定しない */
function pendingAdminPasswordReset(admin: AdminRecord): { hash: string; id: string } | null {
  const hash = process.env.DEMO_ADMIN_PASSWORD_RESET_HASH
  if (!hash) return null
  if (!/^s1\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(hash)) {
    throw new DemoTrialError(503, "運営のパスワード再設定が正しく構成されていません")
  }
  const id = createHash("sha256").update(hash).digest("hex")
  return admin.passwordResetId === id ? null : { hash, id }
}

/** 既存の認証情報を置換せず、運用担当者が明示的に追加したパスワードを受け付ける */
function extraAdminPasswordHash(): string | null {
  const hash = process.env.DEMO_ADMIN_EXTRA_PASSWORD_HASH ?? ""
  return /^s1\$[a-f0-9]{32}\$[a-f0-9]{64}$/.test(hash) ? hash : null
}

// ---- 運営 ----

export async function adminConfigured(kv: DemoKv): Promise<boolean> {
  return (await readAdmin(kv)) !== null
}

/**
 * 運営のログイン。まだ登録が無ければ、このパスワードを運営のパスワードとして登録する
 * （登録は運営用 URL でだけ許す — 呼び出し側で確認する）。成功したら Cookie の値を返す
 */
export async function adminLogin(kv: DemoKv, password: string, ip: string | null, now = Date.now()): Promise<string> {
  await guardFailures(kv, "admin", ip)
  let rawAdmin = await kv.get(KEY_ADMIN)
  let admin = rawAdmin ? JSON.parse(rawAdmin) as AdminRecord : null
  if (!admin) {
    if (password.length < ADMIN_PASSWORD_MIN_LENGTH) {
      throw new DemoTrialError(
        400,
        `運営のパスワードを登録します。${ADMIN_PASSWORD_MIN_LENGTH}文字以上のパスワードを入力してください（最初にログインしたパスワードが登録されます）`,
      )
    }
    const record: AdminRecord = { passwordHash: await hashPassword(password), signingKey: randomBytes(32).toString("hex") }
    // 同時に登録されたら先に保存した方を使う
    await kv.setIfAbsent(KEY_ADMIN, JSON.stringify(record))
    rawAdmin = (await kv.get(KEY_ADMIN))!
    admin = JSON.parse(rawAdmin) as AdminRecord
  }
  const extra = extraAdminPasswordHash()
  if (extra && await verifyPassword(password, extra)) {
    const exp = Math.floor(now / 1000) + ADMIN_SESSION_SECONDS
    return `ap.${exp}.${sign(admin.signingKey, `admin-extra:${exp}:${extra}`)}`
  }
  // 再設定が完了するまでは旧パスワードと既存セッションを維持する。
  const existingPasswordMatches = await verifyPassword(password, admin.passwordHash)
  const recovery = existingPasswordMatches ? null : pendingAdminPasswordReset(admin)
  if (!existingPasswordMatches && !(recovery && await verifyPassword(password, recovery.hash))) {
    await recordFailure(kv, "admin", ip)
    throw new DemoTrialError(401, LOGIN_FAILED_MESSAGE)
  }
  if (recovery) {
    const updated: AdminRecord = {
      ...admin, passwordHash: recovery.hash, passwordResetId: recovery.id,
      adminSigningKey: randomBytes(32).toString("hex"),
    }
    if (!(await kv.compareAndSet(KEY_ADMIN, rawAdmin!, JSON.stringify(updated)))) {
      throw new DemoTrialError(409, "認証情報が更新されました。もう一度ログインしてください")
    }
    admin = updated
    authAudit({ requestId: randomUUID(), operation: "session", method: "POST", action: "reset_completed", subjectId: operatorId(process.env.DEMO_ADMIN_EMAIL ?? "primary"), status: 200, reason: "success" })
  }
  const exp = Math.floor(now / 1000) + ADMIN_SESSION_SECONDS
  return `${exp}.${sign(admin.adminSigningKey ?? admin.signingKey, `admin:${exp}`)}`
}

export async function verifyAdminSession(kv: DemoKv, cookie: string | undefined, now = Date.now()): Promise<boolean> {
  if (!cookie) return false
  if (cookie.startsWith("op.")) return verifyAdditionalAdminSession(kv, cookie, now)
  if (cookie.startsWith("ap.")) {
    const [, exp, signature, remainder] = cookie.split(".")
    if (!signature || remainder !== undefined || !Number.isFinite(Number(exp)) || Number(exp) * 1000 <= now) return false
    const extra = extraAdminPasswordHash()
    const admin = await readAdmin(kv)
    return Boolean(extra && admin && sameSignature(signature, sign(admin.signingKey, `admin-extra:${exp}:${extra}`)))
  }
  const [exp, signature, extra] = cookie.split(".")
  if (!exp || !signature || extra !== undefined || !Number.isFinite(Number(exp)) || Number(exp) * 1000 <= now) return false
  const admin = await readAdmin(kv)
  return admin !== null && sameSignature(signature, sign(admin.adminSigningKey ?? admin.signingKey, `admin:${exp}`))
}

// ---- トライアルの管理（運営） ----

export async function listTrials(kv: DemoKv, now = Date.now(), actor?: OperationsIdentity): Promise<TrialSummary[]> {
  return sortTrials((await readTrials(kv)).filter((t) => !actor || actor.role === "PLATFORM_ADMIN" || t.agencyId === actor.id).map((t) => summarize(t, now)))
}

export async function createTrial(kv: DemoKv, input: CreateTrialRequest, now = Date.now(), actor?: OperationsIdentity, agencyId?: string | null): Promise<TrialCredentials> {
  const password = randomPassword()
  const secret = await hashPassword(password)
  // ログインIDの重複確認と件数上限は読んだ時点の一覧に依存する。hash の個別CASでは新規IDどうしを
  // 比べられないため、作成だけは短いロックで直列化する。更新・削除はレコードごとのCASが守る
  const owner = randomUUID()
  const started = Date.now()
  while (!(await kv.setIfAbsent(KEY_TRIAL_CREATE_LOCK, owner, TRIAL_CREATE_LOCK_MS))) {
    if (Date.now() - started >= TRIAL_CREATE_LOCK_WAIT_MS) {
      throw new DemoTrialError(409, "別のトライアル作成を処理しています。少し待ってからやり直してください")
    }
    await new Promise((resolve) => setTimeout(resolve, TRIAL_CREATE_LOCK_RETRY_MS))
  }
  try {
    const record = newTrialRecord(input, await readTrials(kv), secret, now)
    record.encryptedPassword = encryptTrialPassword(record.id, password)
    record.agencyId = actor?.role === "AGENCY" ? actor.id : agencyId ?? null
    const loginUrl = trialLoginUrl(record.id)
    // 10秒を過ぎてロックが別の作成へ移っていたら、古い作成を書き込まない
    if (!(await kv.hsetIfEquals(KEY_TRIAL_CREATE_LOCK, owner, KEY_TRIALS, record.id, JSON.stringify(record)))) {
      throw new DemoTrialError(409, "別のトライアル作成を処理しています。少し待ってからやり直してください")
    }
    return { trial: summarize(record, now), password, loginUrl, shareUrl: trialShareUrl(record), redisplayable: true }
  } finally {
    await kv.compareAndDelete(KEY_TRIAL_CREATE_LOCK, owner).catch(() => false)
  }
}

export async function updateTrial(kv: DemoKv, id: string, input: UpdateTrialRequest, now = Date.now(), actor?: OperationsIdentity): Promise<TrialSummary> {
  const { raw, record: current } = await readTrialEntry(kv, id, actor)
  const record = applyTrialUpdate(current, input, now)
  await writeTrialCas(kv, raw, record)
  return summarize(record, now)
}

/** パスワードを作り直す。ログイン中の端末の Cookie も使えなくなる（署名に今のハッシュを含めているため） */
export async function resetTrialPassword(kv: DemoKv, id: string, now = Date.now(), actor?: OperationsIdentity): Promise<TrialCredentials> {
  const password = randomPassword()
  const { raw, record: current } = await readTrialEntry(kv, id, actor)
  const record = { ...current, secret: await hashPassword(password) }
  record.encryptedPassword = encryptTrialPassword(record.id, password)
  const loginUrl = trialLoginUrl(record.id)
  await writeTrialCas(kv, raw, record)
  return { trial: summarize(record, now), password, loginUrl, shareUrl: trialShareUrl(record), redisplayable: true }
}

/** 呼び出し側で運営セッション必須。旧レコードはパスワードを変えずに null を返す */
export async function trialLoginInfo(kv: DemoKv, id: string, now = Date.now(), actor?: OperationsIdentity): Promise<TrialLoginInfo> {
  const record = await findTrial(kv, id, actor)
  return {
    trial: summarize(record, now),
    password: record.encryptedPassword ? decryptTrialPassword(record.id, record.encryptedPassword) : null,
    loginUrl: trialLoginUrl(record.id),
    shareUrl: trialShareUrl(record),
    redisplayable: Boolean(record.encryptedPassword),
  }
}

export async function deleteTrial(kv: DemoKv, id: string, actor?: OperationsIdentity): Promise<void> {
  const { raw } = await readTrialEntry(kv, id, actor)
  if (!(await kv.hashCompareAndDelete(KEY_TRIALS, id, raw))) {
    throw new DemoTrialError(409, "トライアルが更新されました。最新の状態を確認してから再操作してください")
  }
  const approvalKeys = Object.values(await kv.hgetall(rankApprovalIndexKey(id)))
  await Promise.all(approvalKeys.map(key => kv.del(key)))
  await kv.del(rankApprovalIndexKey(id))
  await kv.del(`usage:trial:${id}`)
}

/** 全体管理者だけが担当を変更する。呼び出し側で代理店の有効性を確認する */
export async function assignTrial(kv: DemoKv, id: string, agencyId: string | null): Promise<TrialSummary> {
  const { raw, record: current } = await readTrialEntry(kv, id)
  const record = { ...current, agencyId }
  await writeTrialCas(kv, raw, record)
  return summarize(record)
}

/** 署名付きの専用URL。再発行で失効し、IDだけでは認証できない。 */
function trialShareUrl(record: DemoTrialRecord): string {
  const exp = Math.floor(Date.parse(record.expiresAt) / 1000)
  const signature = sign(record.secret, `trial-access:${record.id}:${exp}`)
  const url = new URL(trialLoginUrl(record.id))
  url.pathname = `/demo/${record.id}/v1.${exp}.${signature}`
  url.search = ""
  return url.toString()
}

export async function trialLinkLogin(kv: DemoKv, id: string, token: string, ip: string | null, now = Date.now()): Promise<TrialLoginSuccess> {
  return trialLinkLoginAttempt(kv, id, token, ip, now, 0)
}

async function trialLinkLoginAttempt(kv: DemoKv, id: string, token: string, ip: string | null, now: number, retry: number): Promise<TrialLoginSuccess> {
  await guardFailures(kv, "trial-link", ip)
  const [version, expRaw, signature, extra] = token.split(".")
  const exp = Number(expRaw)
  const entry = (await readTrialEntries(kv)).find((item) => item.record.id === id)
  const record = entry?.record
  if (!entry || !record || version !== "v1" || extra !== undefined || !signature || !Number.isSafeInteger(exp)
    || exp * 1000 <= now || !sameSignature(signature, sign(record.secret, `trial-access:${id}:${exp}`))) {
    await recordFailure(kv, "trial-link", ip)
    throw new DemoTrialError(401, "このデモリンクは無効または期限切れです。担当者に新しいリンクをご確認ください")
  }
  if (!record.isActive) throw new DemoTrialError(401, "このデモリンクは停止されています。担当者にお問い合わせください")
  assertCanLogin(record, now)
  const admin = await readAdmin(kv)
  if (!admin) throw new DemoTrialError(401, LOGIN_FAILED_MESSAGE)
  const sessionExp = Math.min(exp, Math.floor(now / 1000) + TRIAL_SESSION_SECONDS)
  try {
    await writeTrialCas(kv, entry.raw, { ...record, lastLoginAt: new Date(now).toISOString() })
  } catch (err) {
    // 同時ログインの lastLoginAt だけで競合したときは、最新のレコードを読み直して入れる。
    // 停止・再発行・削除に変わっていれば、読み直した値に対する確認で失敗する
    if (isTrialWriteConflict(err) && retry < LOGIN_WRITE_RETRY_COUNT) {
      return trialLinkLoginAttempt(kv, id, token, ip, now, retry + 1)
    }
    throw err
  }
  return { email: record.loginEmail!, name: record.name, expiresAt: record.expiresAt,
    cookie: `${id}.${sessionExp}.${trialSignature(admin, record, sessionExp)}` }
}

// ---- トライアルの ID でのログイン（配布用 URL を含むどの URL でも） ----

function trialSignature(admin: AdminRecord, record: DemoTrialRecord, exp: number): string {
  return sign(admin.signingKey, `trial:${record.id}:${exp}:${record.secret}`)
}

export async function trialLogin(
  kv: DemoKv,
  email: string,
  password: string,
  ip: string | null,
  now = Date.now(),
  trialId?: string,
): Promise<TrialLoginSuccess> {
  return trialLoginAttempt(kv, email, password, ip, now, trialId, 0)
}

async function trialLoginAttempt(
  kv: DemoKv,
  email: string,
  password: string,
  ip: string | null,
  now: number,
  trialId: string | undefined,
  retry: number,
): Promise<TrialLoginSuccess> {
  const loginEmail = email.trim().toLowerCase()
  await guardFailures(kv, "trial", ip)
  const entry = (await readTrialEntries(kv)).find(({ record: t }) => trialId ? t.id === trialId : t.loginEmail === loginEmail)
  const record = entry?.record
  // アカウントの有無で応答・計算時間を分けない。無いときも同じ scrypt を通す
  const passwordMatches = await verifyPassword(password, record?.secret ?? MISSING_ACCOUNT_PASSWORD_HASH)
  if (!entry || !record || !passwordMatches) {
    await recordFailure(kv, "trial", ip)
    throw new DemoTrialError(401, LOGIN_FAILED_MESSAGE)
  }
  assertCanLogin(record, now)
  const admin = await readAdmin(kv)
  if (!admin) throw new DemoTrialError(401, LOGIN_FAILED_MESSAGE)
  try {
    await writeTrialCas(kv, entry.raw, { ...record, lastLoginAt: new Date(now).toISOString() })
  } catch (err) {
    if (isTrialWriteConflict(err) && retry < LOGIN_WRITE_RETRY_COUNT) {
      return trialLoginAttempt(kv, email, password, ip, now, trialId, retry + 1)
    }
    throw err
  }
  const exp = Math.floor(now / 1000) + TRIAL_SESSION_SECONDS
  return { email: record.loginEmail!, name: record.name, expiresAt: record.expiresAt, cookie: `${record.id}.${exp}.${trialSignature(admin, record, exp)}` }
}

/**
 * ログイン中のトライアルがまだ使えるか（画面を開き直したときに確認する）。
 * 停止・期限切れ・パスワード再発行・削除で使えなくなる
 */
export async function trialSession(
  kv: DemoKv,
  cookie: string | undefined,
  now = Date.now(),
  expectedTrialId?: string,
): Promise<{ active: true; name: string; expiresAt: string; email: string } | { active: false; message: string }> {
  const ended = { active: false as const, message: "トライアルのログインが無効になりました。もう一度ログインしてください" }
  if (!cookie) return ended
  const [id, expRaw, signature] = cookie.split(".")
  if (expectedTrialId && id !== expectedTrialId) return ended
  const exp = Number(expRaw)
  if (!id || !signature || !Number.isFinite(exp) || exp * 1000 <= now) return ended
  const [admin, record] = await Promise.all([readAdmin(kv), readTrials(kv).then((all) => all.find((t) => t.id === id))])
  if (!admin || !record || !sameSignature(signature, trialSignature(admin, record, exp))) return ended
  try {
    assertCanLogin(record, now)
  } catch (err) {
    return { active: false, message: err instanceof DemoTrialError && err.status === 401 && record.isActive ? err.message : ended.message }
  }
  return { active: true, name: record.name, expiresAt: record.expiresAt, email: record.loginEmail! }
}

// ---- 追加の運営アカウント。従来の demo:admin と署名鍵は変更しない ----
export interface AdditionalAdminRecord { email: string; passwordHash: string; signingKey: string; disabled?: boolean; suspendedPasswordHash?: string; pending?: { tokenHash: string; expiresAt: string; kind: "invite" | "reset" } }
interface OperatorInvite { email: string; tokenHash: string; expiresAt: string }
export const operatorId = (email: string) => createHash("sha256").update(email.trim().toLowerCase()).digest("hex")
export const operatorKey = (id: string) => `demo:operator:${id}`

/** 招待トークンによる認証。公開IDを知っているだけでは初回パスワードを登録できない */
export async function activateAdditionalAdmin(kv: DemoKv, id: string, token: string, password: string, ip: string | null, now = Date.now()): Promise<{ email: string }> {
  await guardFailures(kv, "operator-activate", ip)
  let invites: OperatorInvite[]
  try {
    invites = JSON.parse(process.env.DEMO_OPERATOR_INVITES ?? "[]") as OperatorInvite[]
    if (!Array.isArray(invites)) throw new Error("invalid configuration")
  } catch { throw new DemoTrialError(503, "運営の招待設定を確認してください") }
  const invite = invites.find((item) => typeof item.email === "string" && operatorId(item.email) === id)
  const actual = createHash("sha256").update(token).digest("hex")
  const valid = invite && typeof invite.tokenHash === "string" && sameSignature(actual, invite.tokenHash)
    && Number.isFinite(Date.parse(invite.expiresAt)) && Date.parse(invite.expiresAt) > now
    && invite.email.trim().toLowerCase() !== process.env.DEMO_ADMIN_EMAIL?.trim().toLowerCase()
  if (!valid) {
    await recordFailure(kv, "operator-activate", ip)
    throw new DemoTrialError(401, "招待リンクが無効または期限切れです")
  }
  const email = invite.email.trim().toLowerCase()
  // 代理店と同じメールのアカウントは、どちらの認証へ進むか分からないため作らない。
  if (await kv.get(`operations:email:${email}`)) throw new DemoTrialError(400, "代理店と同じメールアドレスは運営アカウントに使えません")
  const record: AdditionalAdminRecord = {
    email, passwordHash: await hashPassword(password), signingKey: randomBytes(32).toString("hex"),
  }
  if (!(await kv.setIfAbsent(operatorKey(id), JSON.stringify(record)))) {
    throw new DemoTrialError(409, "この運営アカウントは設定済みです。ログイン画面からログインしてください")
  }
  return { email: record.email }
}

export async function additionalAdminLogin(kv: DemoKv, email: string, password: string, ip: string | null, now = Date.now()): Promise<string> {
  const id = operatorId(email)
  await guardFailures(kv, `operator-login:${id}`, ip)
  const raw = await kv.get(operatorKey(id))
  const record = raw ? JSON.parse(raw) as AdditionalAdminRecord : null
  // 無いアカウント・停止中のアカウントでも同じ scrypt を通し、応答と時間をそろえる
  const passwordMatches = await verifyPassword(password, record?.passwordHash ?? MISSING_ACCOUNT_PASSWORD_HASH)
  if (!record || record.disabled || !passwordMatches) {
    await recordFailure(kv, `operator-login:${id}`, ip)
    throw new DemoTrialError(401, LOGIN_FAILED_MESSAGE)
  }
  const exp = Math.floor(now / 1000) + ADMIN_SESSION_SECONDS
  return `op.${id}.${exp}.${sign(record.signingKey, `operator:${id}:${exp}`)}`
}

async function verifyAdditionalAdminSession(kv: DemoKv, cookie: string, now: number): Promise<boolean> {
  const [version, id, exp, signature, extra] = cookie.split(".")
  if (version !== "op" || !/^[a-f0-9]{64}$/.test(id ?? "") || !signature || extra !== undefined || !Number.isFinite(Number(exp)) || Number(exp) * 1000 <= now) return false
  const raw = await kv.get(operatorKey(id))
  if (!raw) return false
  const record = JSON.parse(raw) as AdditionalAdminRecord
  return !record.disabled && sameSignature(signature, sign(record.signingKey, `operator:${id}:${exp}`))
}

/** Re-authentication for approval; never replaces the logged-in trial identity. */
export async function verifyTrialApprovalPassword(kv: DemoKv, cookie: string | undefined, password: string, ip: string | null) {
  const session = await trialSession(kv, cookie)
  if (!session.active || !cookie) throw new DemoTrialError(401, 'ログインし直してください')
  const id = cookie.split('.')[0]
  await guardFailures(kv, `approval:${id}`, ip)
  const record = await findTrial(kv, id)
  if (!await verifyPassword(password, record.secret)) {
    await recordFailure(kv, `approval:${id}`, ip)
    throw new DemoTrialError(400, '確認用パスワードが正しくありません')
  }
  return { id, name: session.name }
}
