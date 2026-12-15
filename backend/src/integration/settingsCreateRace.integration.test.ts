import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'srace-tenant'
const HOTEL = 'srace-hotel'

describeIntegration('設定マスタの同時作成', () => {
  let prisma: PrismaClient
  let createPriceRankService: typeof import('../services/settingsService.js').createPriceRankService
  let createRoomTypeService: typeof import('../services/settingsService.js').createRoomTypeService
  let createSalesChannelService: typeof import('../services/salesChannelService.js').createSalesChannelService
  let updateSalesChannelService: typeof import('../services/salesChannelService.js').updateSalesChannelService

  beforeAll(async () => {
    ;({ createPriceRankService, createRoomTypeService } = await import('../services/settingsService.js'))
    ;({ createSalesChannelService, updateSalesChannelService } = await import('../services/salesChannelService.js'))
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '設定同時作成テナント' } })
    await prisma.hotel.create({
      data: { id: HOTEL, tenantId: TENANT, name: '設定同時作成ホテル', totalRooms: 100 },
    })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('同じ料金ランクを同時に作っても1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        createPriceRankService({ hotelId: HOTEL, rank: 1, label: 'R01', price1P: 10000, price2P: 18000 })
      )
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(5)
    expect(rejected.every((r) => (r.reason as { statusCode?: number }).statusCode === 409)).toBe(true)
    expect(await prisma.priceRank.count({ where: { hotelId: HOTEL, rank: 1 } })).toBe(1)
  })

  it('同じ部屋タイプコードを同時に作っても1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        createRoomTypeService({ hotelId: HOTEL, name: 'シングル', code: 'STD', capacity: 1, count: 10 })
      )
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(5)
    expect(rejected.every((r) => (r.reason as { statusCode?: number }).statusCode === 409)).toBe(true)
    expect(await prisma.roomType.count({ where: { hotelId: HOTEL, code: 'STD' } })).toBe(1)
  })

  it('同じ販売チャネルコードを同時に作っても1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        createSalesChannelService({ hotelId: HOTEL, code: 'RAKUTEN', name: '楽天トラベル' })
      )
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(5)
    expect(rejected.every((r) => (r.reason as { statusCode?: number }).statusCode === 400)).toBe(true)
    expect(await prisma.salesChannel.count({ where: { hotelId: HOTEL, code: 'RAKUTEN' } })).toBe(1)
  })

  it('販売チャネルの作成と別行のコード変更が同時でも1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    const existing = await prisma.salesChannel.create({
      data: { tenantId: TENANT, hotelId: HOTEL, code: 'UPDOLD', name: '変更前チャネル' },
    })
    const results = await Promise.allSettled([
      createSalesChannelService({ hotelId: HOTEL, code: 'UPDNEW', name: '新しいチャネル' }),
      updateSalesChannelService(existing.id, { hotelId: HOTEL, code: 'UPDNEW', name: '変更後チャネル' }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect((rejected[0].reason as { statusCode?: number }).statusCode).toBe(400)
    expect(await prisma.salesChannel.count({ where: { hotelId: HOTEL, code: 'UPDNEW' } })).toBe(1)
  })
})
