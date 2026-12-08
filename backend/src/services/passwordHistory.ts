import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { verifyPassword } from '../lib/auth.js'
import { PASSWORD_HISTORY_GENERATIONS, PASSWORD_MAX_AGE_DAYS } from '@hotel-revenue-system/shared/validation'

// パスワードの有効期限と履歴（チェックシート 22-5「3か月ごとに更新」に合わせた方針）。
// 履歴は直近 PASSWORD_HISTORY_GENERATIONS 世代（今のパスワードを含む）。今のパスワードは User.password にあるので、
// PasswordHistory には直前の (世代数 − 1) 個だけ残す。管理者が発行した一時パスワードは世代に数えない。

type Db = Prisma.TransactionClient | typeof prisma

interface PasswordOwner {
  id: string
  tenantId: string | null
  password: string
  mustChangePassword: boolean
  passwordChangedAt: Date
}

/** 最後に変えてから PASSWORD_MAX_AGE_DAYS 日を過ぎたら true */
export function isPasswordExpired(passwordChangedAt: Date, now: Date = new Date()): boolean {
  return now.getTime() - passwordChangedAt.getTime() >= PASSWORD_MAX_AGE_DAYS * 86_400_000
}

/**
 * 今のパスワードが一時パスワード（管理者の発行・招待・初期設定）か。
 * 変更待ちで、期限切れではない（一時パスワードの発行時に passwordChangedAt を今にする）もの
 */
export function isTemporaryPassword(user: Pick<PasswordOwner, 'mustChangePassword' | 'passwordChangedAt'>, now = new Date()): boolean {
  return user.mustChangePassword && !isPasswordExpired(user.passwordChangedAt, now)
}

/** 新しいパスワードが直近の世代（今のパスワードを含む）のどれかと同じか */
export async function isReusedPassword(user: Pick<PasswordOwner, 'id' | 'password'>, candidate: string): Promise<boolean> {
  if (await verifyPassword(candidate, user.password)) return true
  const history = await prisma.passwordHistory.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: PASSWORD_HISTORY_GENERATIONS - 1,
    select: { passwordHash: true },
  })
  for (const h of history) {
    if (await verifyPassword(candidate, h.passwordHash)) return true
  }
  return false
}

/**
 * パスワードを置き換える前に、今のパスワードを履歴に残す（一時パスワードは残さない）。
 * 直前の (世代数 − 1) 個より古いものは消す
 */
export async function rememberCurrentPassword(db: Db, user: PasswordOwner): Promise<void> {
  if (isTemporaryPassword(user)) return
  await db.passwordHistory.create({ data: { tenantId: user.tenantId, userId: user.id, passwordHash: user.password } })
  const keep = await db.passwordHistory.findMany({
    where: { userId: user.id },
    orderBy: { createdAt: 'desc' },
    take: Math.max(0, PASSWORD_HISTORY_GENERATIONS - 1),
    select: { id: true },
  })
  await db.passwordHistory.deleteMany({ where: { userId: user.id, id: { notIn: keep.map((k) => k.id) } } })
}
