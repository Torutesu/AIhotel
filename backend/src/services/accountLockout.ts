import { prisma } from '../lib/prisma.js'
import { writeAuditLog } from './auditService.js'

// アカウントのロック（#78）。ログインのパスワード・確認コードの誤りと、多要素認証の設定画面や
// 変更系操作でのパスワード再確認の誤り（21-3・23-2）を同じ回数として数える

/** 連続でこの回数だけ失敗するとアカウントをロックする（#78） */
export const MAX_FAILED_LOGIN_ATTEMPTS = 5
/** ロックの長さ（#78） */
export const ACCOUNT_LOCK_MINUTES = 15
/** 認証済みの再確認でロック中のときに返す文言 */
export const ACCOUNT_LOCKED_MESSAGE = '失敗が続いたため、しばらく操作できません。時間をおいて再度お試しください'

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
  const result = await prisma.$transaction(async (tx) => {
    // 失敗回数の加算・ロック判定・回数リセットを同じ行ロックで直列化する。
    // ロック済みになったあとに待たされていた失敗は回数に足さない。足すとロック明け後に
    // その残り回数の分だけ早く再ロックされてしまう
    const rows = await tx.$queryRaw<Array<{ failedLoginCount: number; lockedUntil: Date | null }>>`
      SELECT "failedLoginCount", "lockedUntil" FROM "User" WHERE "id" = ${user.id} FOR UPDATE
    `
    const current = rows[0]
    if (!current || isLocked(current)) return { locked: false as const, lockedUntil: null }

    const failedLoginCount = current.failedLoginCount + 1
    if (failedLoginCount < MAX_FAILED_LOGIN_ATTEMPTS) {
      await tx.user.update({ where: { id: user.id }, data: { failedLoginCount } })
      return { locked: false as const, lockedUntil: null }
    }

    const lockedUntil = new Date(Date.now() + ACCOUNT_LOCK_MINUTES * 60_000)
    await tx.user.update({
      where: { id: user.id },
      data: { failedLoginCount: 0, lockedUntil },
    })
    return { locked: true as const, lockedUntil }
  })
  if (!result.locked) return

  await writeAuditLog({
    tenantId: user.tenantId,
    userId: user.id,
    action: 'ACCOUNT_LOCKED',
    entity: 'User',
    entityId: user.id,
    newValue: { email: user.email, lockedUntil: result.lockedUntil.toISOString() },
    ipAddress: ctx?.ipAddress,
    userAgent: ctx?.userAgent,
  })
}
