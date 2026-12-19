import { Prisma } from '@prisma/client'
import type { IntegrationKind, IntegrationStatus } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { BadRequestError, NotFoundError } from '../middlewares/errorHandler.js'

// 初期設定を速くする仕組み（#13）: 連携先の記録と、既存ホテルからの設定の複製。

// ======================================
// 連携先（PMS・サイトコントローラー）の記録
// ======================================

export async function listIntegrationsService(hotelId: string) {
  return prisma.hotelIntegration.findMany({ where: { hotelId }, orderBy: { kind: 'asc' } })
}

async function lockHotelIntegration(tx: Prisma.TransactionClient, hotelId: string, kind: IntegrationKind): Promise<void> {
  const key = `${hotelId}:${kind}`
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('hotel-integration-write'), hashtext(${key}))`
}

export async function upsertIntegrationService(
  input: {
    hotelId: string
    kind: IntegrationKind
    product: string
    connectionMethod?: string | null
    status: IntegrationStatus
    note?: string | null
  },
  updatedByUserId: string
) {
  const hotel = await prisma.hotel.findFirst({ where: { id: input.hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  const values = {
    product: input.product,
    connectionMethod: input.connectionMethod ?? null,
    status: input.status,
    note: input.note ?? null,
    updatedByUserId,
  }
  return prisma.$transaction(async (tx) => {
    // 同じ種別の保存・削除を直列化し、監査ログの種別と更新前の値を実際の書き込みに合わせる
    await lockHotelIntegration(tx, input.hotelId, input.kind)
    const before = await tx.hotelIntegration.findUnique({
      where: { hotelId_kind: { hotelId: input.hotelId, kind: input.kind } },
    })
    const after = await tx.hotelIntegration.upsert({
      where: { hotelId_kind: { hotelId: input.hotelId, kind: input.kind } },
      update: values,
      create: { tenantId: hotel.tenantId, hotelId: input.hotelId, kind: input.kind, ...values },
    })
    return { before, after }
  })
}

export async function deleteIntegrationService(hotelId: string, kind: IntegrationKind) {
  return prisma.$transaction(async (tx) => {
    await lockHotelIntegration(tx, hotelId, kind)
    const existing = await tx.hotelIntegration.findUnique({ where: { hotelId_kind: { hotelId, kind } } })
    if (!existing) throw new NotFoundError('連携先')
    await tx.hotelIntegration.deleteMany({ where: { hotelId, kind } })
    return existing
  })
}

// ======================================
// 既存ホテルからの設定の複製
// ======================================

export const COPYABLE_ITEMS = ['roomTypes', 'priceRanks', 'strategy'] as const
export type CopyableItem = (typeof COPYABLE_ITEMS)[number]

const ITEM_LABELS: Record<CopyableItem, string> = {
  roomTypes: '部屋タイプ',
  priceRanks: '料金ランク',
  strategy: '価格戦略',
}

export interface CopySettingsResult {
  tenantId: string
  copied: Partial<Record<CopyableItem, number>>
}

/**
 * 同じテナントの既存ホテルから設定を複製する（系列ホテルの追加を速くする）。
 * 複製先に既に設定がある項目は上書きせず 400 にする（誤操作で既存の設定を消さないため）。
 * 部屋タイプの室数はホテルごとに違うので複製後に調整してもらう（初期設定のチェックリストが合計の不一致を知らせる）。
 */
export async function copyHotelSettingsService(
  targetHotelId: string,
  sourceHotelId: string,
  items: CopyableItem[]
): Promise<CopySettingsResult> {
  if (targetHotelId === sourceHotelId) throw new BadRequestError('複製元と複製先が同じホテルです')

  const [target, source] = await Promise.all([
    prisma.hotel.findFirst({ where: { id: targetHotelId, isActive: true } }),
    prisma.hotel.findFirst({ where: { id: sourceHotelId, isActive: true } }),
  ])
  if (!target) throw new NotFoundError('ホテル')
  // 運営は requireHotelAccess をテナントに関係なく通るので、ここでもテナントの一致を確かめる
  if (!source || source.tenantId !== target.tenantId) throw new NotFoundError('複製元のホテル')

  const tenantId = target.tenantId
  const copied: CopySettingsResult['copied'] = {}
  try {
    await prisma.$transaction(async (tx) => {
      // 複製先が空かの確認を書き込みと同じトランザクションに入れる。
      // トランザクション外で確認すると、確認後に画面や別の複製が入ったことに気付かず一意制約違反になる
      const [roomTypeCount, priceRankCount, strategy] = await Promise.all([
        tx.roomType.count({ where: { hotelId: targetHotelId, isActive: true } }),
        tx.priceRank.count({ where: { hotelId: targetHotelId, isActive: true } }),
        tx.pricingStrategyConfig.findUnique({ where: { hotelId: targetHotelId } }),
      ])
      const conflicts = items.filter(
        (item) =>
          (item === 'roomTypes' && roomTypeCount > 0) ||
          (item === 'priceRanks' && priceRankCount > 0) ||
          (item === 'strategy' && strategy !== null)
      )
      if (conflicts.length > 0) {
        throw new BadRequestError(
          `複製先に既に設定があるため複製できません: ${conflicts.map((c) => ITEM_LABELS[c]).join('・')}`,
          conflicts.map((c) => ({ field: 'items', message: `${ITEM_LABELS[c]}が既に登録されています` }))
        )
      }

      if (items.includes('roomTypes')) {
        const rows = await tx.roomType.findMany({ where: { hotelId: sourceHotelId, isActive: true } })
        // 論理削除済みの行は実績・予約の履歴から参照されていることがあるため物理削除しない。
        // 同じコードはその行を複製内容で復活させ、関係ない削除済み行は残す
        const inactive = await tx.roomType.findMany({
          where: { hotelId: targetHotelId, isActive: false, code: { in: rows.map((r) => r.code) } },
          select: { id: true, code: true },
        })
        const inactiveByCode = new Map(inactive.map((r) => [r.code, r.id]))
        for (const r of rows) {
          const values = { tenantId, hotelId: targetHotelId, name: r.name, code: r.code, capacity: r.capacity, count: r.count, sortOrder: r.sortOrder }
          const inactiveId = inactiveByCode.get(r.code)
          if (!inactiveId) {
            await tx.roomType.create({ data: values })
            continue
          }
          const revived = await tx.roomType.updateMany({ where: { id: inactiveId, hotelId: targetHotelId, isActive: false }, data: { ...values, isActive: true } })
          if (revived.count !== 1) {
            throw new BadRequestError('複製先に既に設定があるため複製できません', [
              { field: 'items', message: '同時に登録された部屋タイプがあります。内容を確認してからやり直してください' },
            ])
          }
        }
        copied.roomTypes = rows.length
      }
      if (items.includes('priceRanks')) {
        const rows = await tx.priceRank.findMany({ where: { hotelId: sourceHotelId, isActive: true } })
        const inactive = await tx.priceRank.findMany({
          where: { hotelId: targetHotelId, isActive: false, rank: { in: rows.map((r) => r.rank) } },
          select: { id: true, rank: true },
        })
        const inactiveByRank = new Map(inactive.map((r) => [r.rank, r.id]))
        for (const r of rows) {
          const values = { tenantId, hotelId: targetHotelId, rank: r.rank, label: r.label, price1P: r.price1P, price2P: r.price2P, price3P: r.price3P, price4P: r.price4P }
          const inactiveId = inactiveByRank.get(r.rank)
          if (!inactiveId) {
            await tx.priceRank.create({ data: values })
            continue
          }
          const revived = await tx.priceRank.updateMany({ where: { id: inactiveId, hotelId: targetHotelId, isActive: false }, data: { ...values, isActive: true } })
          if (revived.count !== 1) {
            throw new BadRequestError('複製先に既に設定があるため複製できません', [
              { field: 'items', message: '同時に登録された料金ランクがあります。内容を確認してからやり直してください' },
            ])
          }
        }
        copied.priceRanks = rows.length
      }
      if (items.includes('strategy')) {
        const config = await tx.pricingStrategyConfig.findUnique({ where: { hotelId: sourceHotelId } })
        if (config) {
          const { id: _id, hotelId: _h, tenantId: _t, createdAt: _c, updatedAt: _u, updatedByUserId: _by, ...values } = config
          await tx.pricingStrategyConfig.create({ data: { ...values, tenantId, hotelId: targetHotelId } })
        }
        copied.strategy = config ? 1 : 0
      }
    })
  } catch (error) {
    // 確認後に入った同時書き込みが一意制約に当たった場合も、部分適用はロールバックされる。
    // 既存データを上書きしたわけではないので、500/409 ではなく複製先が空でないことを示す 400 にそろえる
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new BadRequestError('複製先に既に設定があるため複製できません', [
        { field: 'items', message: '同時に登録された設定があります。内容を確認してからやり直してください' },
      ])
    }
    throw error
  }

  return { tenantId, copied }
}
