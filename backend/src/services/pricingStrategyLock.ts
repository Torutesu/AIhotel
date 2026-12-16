import type { Prisma, PricingStrategyConfig } from '@prisma/client'
import { NotFoundError } from '../middlewares/errorHandler.js'

/**
 * 価格戦略の行を作り、書き込みが終わるまで行ロックを取る。
 * 新しく作ったときは before を null にし、既存行ならロック取得後の値を返す
 */
export async function lockPricingStrategyConfig(
  tx: Prisma.TransactionClient,
  hotelId: string,
  tenantId: string
): Promise<{ before: PricingStrategyConfig | null; current: PricingStrategyConfig }> {
  const inserted = await tx.pricingStrategyConfig.createMany({ data: [{ hotelId, tenantId }], skipDuplicates: true })
  const rows = await tx.$queryRaw<PricingStrategyConfig[]>`
    SELECT * FROM "PricingStrategyConfig" WHERE "hotelId" = ${hotelId} FOR UPDATE
  `
  const current = rows[0]
  if (!current) throw new NotFoundError('価格戦略')
  return { before: inserted.count === 1 ? null : current, current }
}
