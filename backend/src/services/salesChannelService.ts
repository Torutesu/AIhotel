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
  // 予約明細・実績の channel は大文字小文字を区別せずに引くので、Rakuten/RAKUTEN のような重複も作らない。
  // Prisma の insensitive は PostgreSQL の ILIKE になり、_ や % をワイルドカードにするため JS で完全一致を比べる
  const normalized = code.toUpperCase()
  const existing = await db.salesChannel.findMany({
    where: { hotelId, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { code: true },
  })
  if (existing.some((channel) => channel.code.toUpperCase() === normalized)) {
    throw new BadRequestError('同じチャネルが登録されています', [{ field: 'code', message: `${code} は登録済みです` }])
  }
}

export async function lockSalesChannels(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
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

// 過去の実績と予約は文字列で紐づくため、利用中のキーの変更は移行手順が必要。
export async function requireUnusedKeys(tx: SalesChannelDb, scope: { tenantId: string; hotelId: string }, keys: string[]) {
  if (!keys.length) return
  const channel = { in: keys, mode: 'insensitive' as const }
  const used = await tx.otaChannelData.findFirst({ where: { ...scope, channel }, select: { id: true } })
    ?? await tx.reservation.findFirst({ where: { ...scope, channel }, select: { id: true } })
  if (used) throw new BadRequestError('実績または予約で使用中のチャネル識別子は変更できません')
}

export async function updateSalesChannelService(id: string, input: SalesChannelInput) {
  return prisma.$transaction(async (tx) => {
    // 作成・削除とも同じ鍵に載せ、確認した行やコードが書き込みまでに変わらないようにする
    await lockSalesChannels(tx, input.hotelId)
    const before = await find(tx, id, input.hotelId)
    await requireUnusedKeys(tx, { tenantId: before.tenantId, hotelId: input.hotelId }, [
      ...(input.code !== before.code ? [before.code, before.name] : []),
      ...(input.name !== before.name && before.name !== before.code ? [before.name] : []),
    ])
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

/** channel の値 → マスタ（code と表示名のどちらでも当てる。大文字小文字は区別しない。code を表示名より先に当てる） */
export function channelLookup(channels: Array<{ code: string; name: string; category: string | null; commissionRate: number | null }>) {
  type Entry = { channel: (typeof channels)[number]; ambiguous: boolean }
  const codes = new Map<string, Entry>()
  const names = new Map<string, Entry>()
  const add = (map: Map<string, Entry>, key: string, channel: (typeof channels)[number]) => {
    const existing = map.get(key)
    if (existing) existing.ambiguous = true
    else map.set(key, { channel, ambiguous: false })
  }
  for (const c of channels) {
    add(codes, c.code.trim().toUpperCase(), c)
    add(names, c.name.trim().toUpperCase(), c)
  }
  // 表示名が別チャネルの code と同じでも、code を書いた行が code 側へ行くようにする。
  // 大文字小文字だけの違いで重複していても、完全一致した code・表示名は一意に当てる。
  // 完全一致しない大小違いや同じ表示名は後勝ちで別チャネルにしない
  // （曖昧な指定はエラーにし、マスタを直すか一意な code で指定してもらう）
  return (value: string) => {
    const trimmed = value.trim()
    const exactCodes = channels.filter((c) => c.code.trim() === trimmed)
    if (exactCodes.length === 1) return exactCodes[0]
    const key = trimmed.toUpperCase()
    const byCode = codes.get(key)
    if (byCode) return byCode.ambiguous ? undefined : byCode.channel
    const exactNames = channels.filter((c) => c.name.trim() === trimmed)
    if (exactNames.length === 1) return exactNames[0]
    const byName = names.get(key)
    return byName && !byName.ambiguous ? byName.channel : undefined
  }
}
