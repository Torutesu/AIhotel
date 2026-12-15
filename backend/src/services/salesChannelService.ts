import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { BadRequestError, NotFoundError } from '../middlewares/errorHandler.js'
import type { SalesChannelInput } from '../lib/validators.js'

// 販売チャネルのマスタ（はいむるぶし導入計画 P1-5、A-06）。
// 予約明細・チャネル別実績の channel の値（code）を、表示名・区分（OTA・リアル AGT・直販 など）・手数料率に結びつける。
// ネット ADR = Σ 税抜売上 ×（1 − 手数料率）÷ 室数（analysisService の aggregateChannels）

const SELECT = { id: true, tenantId: true, hotelId: true, code: true, name: true, category: true, commissionRate: true, sortOrder: true } as const

export async function listSalesChannelsService(hotelId: string) {
  return prisma.salesChannel.findMany({ where: { hotelId }, orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }], select: SELECT })
}

type SalesChannelDb = Prisma.TransactionClient | typeof prisma

async function loadHotel(db: SalesChannelDb, hotelId: string) {
  const hotel = await db.hotel.findFirst({ where: { id: hotelId, isActive: true }, select: { id: true, tenantId: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  return hotel
}

async function ensureCodeFree(db: SalesChannelDb, hotelId: string, code: string, excludeId?: string) {
  const dup = await db.salesChannel.findFirst({ where: { hotelId, code, ...(excludeId ? { id: { not: excludeId } } : {}) }, select: { id: true } })
  if (dup) throw new BadRequestError('同じチャネルが登録されています', [{ field: 'code', message: `${code} は登録済みです` }])
}

async function lockSalesChannels(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('sales-channel-write'), hashtext(${hotelId}))`
}

const data = (input: SalesChannelInput) => ({
  code: input.code,
  name: input.name,
  category: input.category ?? null,
  commissionRate: input.commissionRate ?? null,
  ...(input.sortOrder != null ? { sortOrder: input.sortOrder } : {}),
})

export async function createSalesChannelService(input: SalesChannelInput) {
  return prisma.$transaction(async (tx) => {
    // コードの確認と作成を直列化し、同じチャネルの同時作成が一意制約違反（500）にならないようにする
    await lockSalesChannels(tx, input.hotelId)
    const hotel = await loadHotel(tx, input.hotelId)
    await ensureCodeFree(tx, hotel.id, input.code)
    return tx.salesChannel.create({ data: { tenantId: hotel.tenantId, hotelId: hotel.id, ...data(input) }, select: SELECT })
  })
}

async function find(db: SalesChannelDb, id: string, hotelId: string) {
  const found = await db.salesChannel.findFirst({ where: { id, hotelId }, select: SELECT })
  if (!found) throw new NotFoundError('販売チャネル')
  return found
}

export async function updateSalesChannelService(id: string, input: SalesChannelInput) {
  return prisma.$transaction(async (tx) => {
    // 作成・削除とも同じ鍵に載せ、確認した行やコードが書き込みまでに変わらないようにする
    await lockSalesChannels(tx, input.hotelId)
    const before = await find(tx, id, input.hotelId)
    await ensureCodeFree(tx, input.hotelId, input.code, id)
    const after = await tx.salesChannel.update({ where: { id }, data: data(input), select: SELECT })
    return { before, after }
  })
}

export async function deleteSalesChannelService(id: string, hotelId: string) {
  return prisma.$transaction(async (tx) => {
    await lockSalesChannels(tx, hotelId)
    const found = await find(tx, id, hotelId)
    await tx.salesChannel.delete({ where: { id } })
    return found
  })
}

/** channel の値 → マスタ（code と表示名のどちらでも当てる。大文字小文字は区別しない） */
export function channelLookup(channels: Array<{ code: string; name: string; category: string | null; commissionRate: number | null }>) {
  const map = new Map<string, (typeof channels)[number]>()
  for (const c of channels) {
    map.set(c.name.trim().toUpperCase(), c)
    map.set(c.code.trim().toUpperCase(), c)
  }
  return (value: string) => map.get(value.trim().toUpperCase())
}
