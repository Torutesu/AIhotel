import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { config } from '../lib/config.js'
import { APP_NAME } from '../lib/brand.js'
import { verifyPassword } from '../lib/auth.js'
import {
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  otpauthUri,
  verifyTotp,
} from '../lib/totp.js'
import { ApiError, BadRequestError, ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import { logger } from '../utils/logger.js'
import type { UserActor } from './usersService.js'
import { isLocked, registerFailedAttempt, type RequestContext } from './accountLockout.js'

// 多要素認証（TOTP — クラウドチェック 21-3・23-2「全ロールの MFA」）。
//
// - 本人が設定タブで始める: 秘密鍵を作って QR コード（otpauth URI）を出す → 認証アプリのコードを1回入れて有効にする
//   → 回復コードを10個、1回だけ見せる（DB にはハッシュだけ）
// - 有効な人はログインでパスワードに加えて6桁のコード（か回復コード）を入れる（authService.loginService）
// - 端末をなくしたら、回復コードでログインして設定し直すか、管理者がリセットする（一時パスワードの発行と同じ権限）
// - 秘密鍵は MFA_ENCRYPTION_KEY（AES-256-GCM）で暗号化して持つ。未設定の環境では設定を始められない

// 秘密の列は lib/prisma.ts の既定では読まない。ここでは select で明示して読む

export const MFA_CODE_REQUIRED_MESSAGE = '認証アプリの確認コード（6桁）か回復コードを入力してください'
/** パスワードは正しく、確認コードだけが未入力。ログインの1段目なので、失敗とは数えない（routes/auth.ts の loginLimiter） */
export class MfaCodeRequiredError extends ApiError {
  constructor() {
    super(401, MFA_CODE_REQUIRED_MESSAGE, [{ field: 'mfaCode', message: MFA_CODE_REQUIRED_MESSAGE }])
  }
}
export const MFA_CODE_INVALID_MESSAGE = '確認コードが正しくありません'
const MFA_UNAVAILABLE_MESSAGE = '多要素認証の確認ができません。時間をおいて再度お試しいただくか、運用担当に連絡してください'
const LOCKED_MESSAGE = '失敗が続いたため、しばらく操作できません。時間をおいて再度お試しください'

function encryptionKey(): string {
  if (!config.MFA_ENCRYPTION_KEY) {
    throw new ApiError(503, 'この環境では多要素認証を設定できません（MFA_ENCRYPTION_KEY が未設定です）。運用担当に連絡してください')
  }
  return config.MFA_ENCRYPTION_KEY
}

export interface MfaStatus {
  /** この環境で多要素認証を使えるか（暗号化の鍵が設定されているか） */
  available: boolean
  enabled: boolean
  enabledAt: Date | null
  recoveryCodesRemaining: number
}

export async function getMfaStatusService(userId: string): Promise<MfaStatus> {
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { mfaEnabled: true, mfaEnabledAt: true, mfaRecoveryCodes: true },
  })
  if (!user) throw new NotFoundError('ユーザー')
  return {
    available: Boolean(config.MFA_ENCRYPTION_KEY),
    enabled: user.mfaEnabled,
    enabledAt: user.mfaEnabledAt,
    recoveryCodesRemaining: user.mfaEnabled ? user.mfaRecoveryCodes.length : 0,
  }
}

/** 設定を始める。新しい秘密鍵を作り、確認が済むまでは「途中」の鍵として持つ（やり直すたびに作り直す） */
export async function startMfaSetupService(userId: string): Promise<{ secret: string; otpauthUri: string }> {
  const key = encryptionKey()
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { email: true, mfaEnabled: true, mfaPendingSecret: true },
  })
  if (!user) throw new NotFoundError('ユーザー')
  if (user.mfaEnabled) throw new ApiError(409, '多要素認証は既に有効です。設定し直すときは、いったん無効にしてください')
  const secret = generateTotpSecret()
  const started = await prisma.user.updateMany({
    where: { id: userId, mfaEnabled: false, mfaPendingSecret: user.mfaPendingSecret },
    data: { mfaPendingSecret: encryptSecret(secret, key) },
  })
  if (started.count === 0) {
    throw new ConflictError('別の操作で多要素認証の設定が変わりました。画面を開き直して確認してください')
  }
  return { secret, otpauthUri: otpauthUri(secret, user.email, APP_NAME) }
}

/** パスワードを再確認し、認証アプリのコードを確かめて有効にする。回復コードを返す（この1回だけ） */
export async function enableMfaService(userId: string, password: string, code: string, ctx?: RequestContext): Promise<{ recoveryCodes: string[] }> {
  const key = encryptionKey()
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { id: true, tenantId: true, email: true },
  })
  if (!user) throw new NotFoundError('ユーザー')

  const result = await prisma.$transaction(async (tx): Promise<{ ok: true; recoveryCodes: string[] } | { ok: false; reason: 'password' | 'code' }> => {
    // パスワードの確認から有効化までを同じ行ロックで直列化する。パスワード変更・設定のやり直しと
    // 入れ違って、読んだ時点のパスワードや pending secret で後から有効化しない
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE
    `
    if (!locked[0]) throw new NotFoundError('ユーザー')
    const current = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { lockedUntil: true, password: true, mfaEnabled: true, mfaPendingSecret: true },
    })
    if (current.mfaEnabled) throw new ApiError(409, '多要素認証は既に有効です')
    if (!current.mfaPendingSecret) throw new BadRequestError('先に「設定を始める」で QR コードを表示してください')
    if (isLocked(current)) throw new ApiError(429, LOCKED_MESSAGE)
    // セッションだけを盗んだ人が多要素認証を勝手に有効にして本人を締め出せないようにする。
    // パスワード・コードの誤りはログインと同じ失敗として数え、ここを総当たりに使えないようにする
    if (!(await verifyPassword(password, current.password))) return { ok: false, reason: 'password' }
    const secret = decryptSecret(current.mfaPendingSecret, key)
    const step = verifyTotp(secret, code)
    if (step === null) return { ok: false, reason: 'code' }
    const recoveryCodes = generateRecoveryCodes()
    await tx.user.update({
      where: { id: userId },
      data: {
        mfaEnabled: true,
        mfaEnabledAt: new Date(),
        mfaSecret: current.mfaPendingSecret,
        mfaPendingSecret: null,
        mfaLastUsedStep: step,
        mfaRecoveryCodes: recoveryCodes.map((c) => hashRecoveryCode(c, key)),
      },
    })
    return { ok: true, recoveryCodes }
  })

  if (!result.ok) {
    await registerFailedAttempt(user, ctx)
    if (result.reason === 'password') {
      throw new ApiError(400, 'パスワードが正しくありません', [{ field: 'password', message: 'パスワードが正しくありません' }])
    }
    throw new ApiError(400, MFA_CODE_INVALID_MESSAGE, [{ field: 'code', message: '認証アプリに出ている6桁のコードを入力してください（時計がずれていると合いません）' }])
  }
  return { recoveryCodes: result.recoveryCodes }
}

type MfaDb = Prisma.TransactionClient | typeof prisma

async function consumeMfaCodeWith(db: MfaDb, userId: string, code: string, now: number): Promise<'totp' | 'recovery' | null> {
  // 鍵の設定漏れ・取り違えは利用者の誤りではない。失敗として数えて（ロック・不正ログインの通知）しまわないよう、503 で止める
  if (!config.MFA_ENCRYPTION_KEY) {
    logger.error({ userId }, '多要素認証が有効な利用者がいますが MFA_ENCRYPTION_KEY が未設定です。ログインできません')
    throw new ApiError(503, MFA_UNAVAILABLE_MESSAGE)
  }
  const key = config.MFA_ENCRYPTION_KEY
  const user = await db.user.findUnique({
    where: { id: userId },
    select: { mfaEnabled: true, mfaSecret: true, mfaLastUsedStep: true, mfaRecoveryCodes: true },
  })
  if (!user?.mfaEnabled || !user.mfaSecret) return null

  let secret: string
  try {
    secret = decryptSecret(user.mfaSecret, key)
  } catch (error) {
    logger.error({ err: error, userId }, '多要素認証の秘密鍵を復号できません（MFA_ENCRYPTION_KEY が変わった可能性）')
    throw new ApiError(503, MFA_UNAVAILABLE_MESSAGE)
  }

  const step = verifyTotp(secret, code, now, user.mfaLastUsedStep)
  if (step !== null) {
    const { count } = await db.user.updateMany({
      where: { id: userId, OR: [{ mfaLastUsedStep: null }, { mfaLastUsedStep: { lt: step } }] },
      data: { mfaLastUsedStep: step },
    })
    return count === 1 ? 'totp' : null
  }

  const hash = hashRecoveryCode(code, key)
  if (!user.mfaRecoveryCodes.includes(hash)) return null
  // 読んだときと一覧が変わっていないときだけ書く。別の回復コードが同時に使われても、使った方を書き戻さない
  const { count } = await db.user.updateMany({
    where: { id: userId, mfaRecoveryCodes: { equals: user.mfaRecoveryCodes } },
    data: { mfaRecoveryCodes: user.mfaRecoveryCodes.filter((h) => h !== hash) },
  })
  return count === 1 ? 'recovery' : null
}

/**
 * コード（6桁）か回復コードを確かめ、使ったものは二度と使えないようにする。
 * 同時に同じコードが届いても、条件つきの更新で1回だけ通す
 */
export async function consumeMfaCode(userId: string, code: string, now: number = Date.now()): Promise<'totp' | 'recovery' | null> {
  return consumeMfaCodeWith(prisma, userId, code, now)
}

const CLEARED: Prisma.UserUpdateInput = {
  mfaEnabled: false,
  mfaEnabledAt: null,
  mfaSecret: null,
  mfaPendingSecret: null,
  mfaLastUsedStep: null,
  mfaRecoveryCodes: [],
}

const LOCK_FIELDS = { id: true, tenantId: true, email: true, lockedUntil: true } as const

/**
 * 本人が無効にする。パスワードとコード（か回復コード）の両方を求める。
 * どちらの誤りもログインの失敗と同じく数えてロックする（セッションを盗んだ人に、ここで総当たりさせない）
 */
export async function disableMfaService(userId: string, password: string, code: string, ctx?: RequestContext): Promise<void> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { ...LOCK_FIELDS, mfaEnabled: true } })
  if (!user) throw new NotFoundError('ユーザー')
  if (!user.mfaEnabled) throw new BadRequestError('多要素認証は有効になっていません')
  if (isLocked(user)) throw new ApiError(429, LOCKED_MESSAGE)

  const result = await prisma.$transaction(async (tx): Promise<{ ok: true } | { ok: false; reason: 'password' | 'code' }> => {
    // コードの消費と無効化は1つのトランザクションにする。最後の更新に失敗したとき、
    // 使った回復コードだけが消えて再試行できない状態を残さない
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE
    `
    if (!locked[0]) throw new NotFoundError('ユーザー')
    const current = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { password: true, mfaEnabled: true, lockedUntil: true },
    })
    if (!current.mfaEnabled) {
      throw new ConflictError('別の操作で多要素認証の状態が変わりました。画面を開き直して確認してください')
    }
    if (isLocked(current)) throw new ApiError(429, LOCKED_MESSAGE)
    if (!(await verifyPassword(password, current.password))) return { ok: false, reason: 'password' }
    if (!(await consumeMfaCodeWith(tx, userId, code, Date.now()))) return { ok: false, reason: 'code' }
    await tx.user.update({ where: { id: userId }, data: CLEARED })
    return { ok: true }
  })

  if (!result.ok) {
    await registerFailedAttempt(user, ctx)
    if (result.reason === 'password') {
      throw new ApiError(400, 'パスワードが正しくありません', [{ field: 'password', message: 'パスワードが正しくありません' }])
    }
    throw new ApiError(400, MFA_CODE_INVALID_MESSAGE, [{ field: 'code', message: MFA_CODE_INVALID_MESSAGE }])
  }
}

/** 回復コードを作り直す（残りが少なくなったとき）。コードを求める。古いものは使えなくなる */
export async function regenerateRecoveryCodesService(userId: string, code: string, ctx?: RequestContext): Promise<{ recoveryCodes: string[] }> {
  const key = encryptionKey()
  const user = await prisma.user.findUnique({
    where: { id: userId },
    select: { ...LOCK_FIELDS, mfaEnabled: true, mfaRecoveryCodes: true },
  })
  if (!user) throw new NotFoundError('ユーザー')
  if (!user.mfaEnabled) throw new BadRequestError('多要素認証は有効になっていません')
  if (isLocked(user)) throw new ApiError(429, LOCKED_MESSAGE)

  const result = await prisma.$transaction(async (tx): Promise<{ ok: true; recoveryCodes: string[] } | { ok: false }> => {
    // 使ったコードの消費と新しいコードへの入れ替えを1つのトランザクションにする。
    // 競合で入れ替えられなかったときに、使った回復コードだけが消えないようにする
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "User" WHERE "id" = ${userId} FOR UPDATE
    `
    if (!locked[0]) throw new NotFoundError('ユーザー')
    const current = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { mfaEnabled: true, mfaRecoveryCodes: true, lockedUntil: true },
    })
    if (!current.mfaEnabled) {
      throw new ConflictError('別の操作で多要素認証の状態が変わりました。画面を開き直して確認してください')
    }
    if (isLocked(current)) throw new ApiError(429, LOCKED_MESSAGE)
    const sameCodes = current.mfaRecoveryCodes.length === user.mfaRecoveryCodes.length
      && current.mfaRecoveryCodes.every((hash, index) => hash === user.mfaRecoveryCodes[index])
    if (!sameCodes) {
      throw new ConflictError('別の操作で回復コードが変わりました。画面を開き直して確認してください')
    }

    if (!(await consumeMfaCodeWith(tx, userId, code, Date.now()))) return { ok: false }
    const recoveryCodes = generateRecoveryCodes()
    await tx.user.update({
      where: { id: userId },
      data: { mfaRecoveryCodes: recoveryCodes.map((c) => hashRecoveryCode(c, key)) },
    })
    return { ok: true, recoveryCodes }
  })

  if (!result.ok) {
    await registerFailedAttempt(user, ctx)
    throw new ApiError(400, MFA_CODE_INVALID_MESSAGE, [{ field: 'code', message: MFA_CODE_INVALID_MESSAGE }])
  }
  return { recoveryCodes: result.recoveryCodes }
}

/**
 * 管理者が利用者の多要素認証を外す（端末をなくし、回復コードも無いとき）。権限は一時パスワードの発行と同じ:
 * 自テナント（ホテルに所属する管理者は自ホテル）の利用者だけ、MANAGER は ADMIN を外せない、運営は運営だけが外せる。
 * 自分のものは外せない（本人は設定タブで無効にする）。以前のセッションはすべて断つ
 */
export async function resetUserMfaService(id: string, actor: UserActor): Promise<{ tenantId: string | null; email: string }> {
  const isPlatformAdmin = actor.role === 'PLATFORM_ADMIN'
  const target = await prisma.user.findFirst({
    where: { id, ...(!isPlatformAdmin && { tenantId: actor.tenantId ?? '__no_tenant__' }) },
    select: { id: true, tenantId: true, hotelId: true, role: true, email: true, mfaEnabled: true },
  })
  if (!target) throw new NotFoundError('ユーザー')
  if (!isPlatformAdmin && actor.hotelId !== null && target.hotelId !== actor.hotelId) throw new NotFoundError('ユーザー')
  if (id === actor.userId) throw new BadRequestError('自分の多要素認証は設定タブの「多要素認証」から無効にしてください')
  if (!isPlatformAdmin && target.role === 'PLATFORM_ADMIN') {
    throw new ApiError(403, '運営（PLATFORM_ADMIN）ユーザーの多要素認証を外せるのは運営のみです')
  }
  if (actor.role === 'MANAGER' && target.role === 'ADMIN') {
    throw new ApiError(403, 'ADMIN ユーザーの多要素認証を外せるのは ADMIN のみです')
  }
  if (!target.mfaEnabled) throw new BadRequestError('この利用者は多要素認証を設定していません')
  await prisma.$transaction(async (tx) => {
    // 権限と対象状態は読んだ時点の値で判断した。昇格・本人の無効化が先に済んでいたら外さない
    const result = await tx.user.updateMany({
      where: { id, role: target.role, mfaEnabled: true },
      data: { ...CLEARED, sessionVersion: { increment: 1 } },
    })
    if (result.count !== 1) {
      throw new ConflictError('別の操作でユーザーのロールか多要素認証の状態が変わりました。画面を読み込み直してからやり直してください')
    }
    await tx.refreshToken.deleteMany({ where: { userId: id } })
  })
  return { tenantId: target.tenantId, email: target.email }
}
