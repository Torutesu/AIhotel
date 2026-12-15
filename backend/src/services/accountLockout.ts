import { prisma } from '../lib/prisma.js'
import { writeAuditLog } from './auditService.js'

// アカウントのロック（#78）。ログインのパスワード・確認コードの誤りと、多要素認証の設定画面での
// パスワード・確認コードの誤り（21-3・23-2）を同じ回数として数える

/** 連続でこの回数だけ失敗するとアカウントをロックする（#78） */
export const MAX_FAILED_LOGIN_ATTEMPTS = 5
/** ロックの長さ（#78） */
export const ACCOUNT_LOCK_MINUTES = 15

export interface RequestContext {
  ipAddress?: string
  userAgent?: string
}

export function isLocked(user: { lockedUntil: Date | null }, now: Date = new Date()): boolean {
  return Boolean(user.lockedUntil && user.lockedUntil > now)
}

/**
 * 失敗を数え、上限に達したらアカウントをロックする（#78）。
 *
 * increment で数えるので、同時に届いた失敗も取りこぼさない。ロックしたら回数は 0 に戻し、
 * ロックが明けたら再び上限まで試せるようにする。ロックは監査ログ ACCOUNT_LOCKED に残す。
 */
export async function registerFailedAttempt(
  user: { id: string; tenantId: string | null; email: string },
  ctx?: RequestContext
): Promise<void> {
  const updated = await prisma.user.update({
    where: { id: user.id },
    data: { failedLoginCount: { increment: 1 } },
    select: { failedLoginCount: true },
  })
  if (updated.failedLoginCount < MAX_FAILED_LOGIN_ATTEMPTS) return

  const lockedUntil = new Date(Date.now() + ACCOUNT_LOCK_MINUTES * 60_000)
  // 上限に届いたあとの回数リセットは1回だけにする。PostgreSQL は行ロック待ちのあと WHERE を評価し直すので、
  // 同時に上限へ届いた失敗のうち後ろのものは、先にリセットされた回数を見てここでは何もしない
  const locked = await prisma.user.updateMany({
    where: { id: user.id, failedLoginCount: { gte: MAX_FAILED_LOGIN_ATTEMPTS } },
    data: { failedLoginCount: 0, lockedUntil },
  })
  if (locked.count !== 1) return
  await writeAuditLog({
    tenantId: user.tenantId,
    userId: user.id,
    action: 'ACCOUNT_LOCKED',
    entity: 'User',
    entityId: user.id,
    newValue: { email: user.email, lockedUntil: lockedUntil.toISOString() },
    ipAddress: ctx?.ipAddress,
    userAgent: ctx?.userAgent,
  })
}
