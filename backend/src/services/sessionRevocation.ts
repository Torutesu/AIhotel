import type { Prisma } from '@prisma/client'

/**
 * テナント単位でセッションを消す前に、所属ユーザーの行をロックする。
 * RefreshToken だけを先に消すと、回転が User 行を持ったまま新しいトークンを作り、
 * 削除の読み取り時点に無かったそのトークンだけが残ることがある。
 * 複数行を同じ順で取るため id 順にする。
 */
export async function lockTenantUsersForSessionRevocation(
  tx: Prisma.TransactionClient,
  tenantId: string
): Promise<void> {
  await tx.$queryRaw<{ id: string }[]>`
    SELECT "id" FROM "User" WHERE "tenantId" = ${tenantId} ORDER BY "id" FOR UPDATE
  `
}
