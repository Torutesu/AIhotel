import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'crace-tenant'
const HOTEL = 'crace-hotel'

describeIntegration('競合ホテルの同時作成', () => {
  let prisma: PrismaClient
  let createCompetitorService: typeof import('../services/settingsService.js').createCompetitorService
  let updateCompetitorService: typeof import('../services/settingsService.js').updateCompetitorService

  beforeAll(async () => {
    ;({ createCompetitorService, updateCompetitorService } = await import('../services/settingsService.js'))
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '競合同時作成テナント' } })
    await prisma.hotel.create({
      data: { id: HOTEL, tenantId: TENANT, name: '競合同時作成ホテル', totalRooms: 100 },
    })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('上限まであと1件のとき同時に作っても1件だけ成功し、残りは500ではなく上限エラーになる', async () => {
    await prisma.competitor.createMany({
      data: Array.from({ length: 4 }, (_, index) => ({
        tenantId: TENANT,
        hotelId: HOTEL,
        name: `既存の競合${index + 1}`,
      })),
    })

    const results = await Promise.allSettled(
      Array.from({ length: 8 }, (_, index) => createCompetitorService({ hotelId: HOTEL, name: `同時の競合${index + 1}` }))
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(7)
    expect(rejected.every((r) => (r.reason as { statusCode?: number }).statusCode === 400)).toBe(true)
    expect(await prisma.competitor.count({ where: { hotelId: HOTEL, isActive: true } })).toBe(5)
  })

  it('有効な競合と同じ名前では作れない', async () => {
    // 上限の確認と混ざらないよう、同時作成で入った1件を無効化して4件に戻す
    const extra = await prisma.competitor.findFirstOrThrow({ where: { hotelId: HOTEL, name: { startsWith: '同時の競合' }, isActive: true } })
    await prisma.competitor.update({ where: { id: extra.id }, data: { isActive: false } })
    await expect(createCompetitorService({ hotelId: HOTEL, name: '既存の競合1' })).rejects.toMatchObject({ statusCode: 400 })
    expect(await prisma.competitor.count({ where: { hotelId: HOTEL, name: '既存の競合1', isActive: true } })).toBe(1)
  })

  it('別の有効な競合と同じ名前へは変更できない', async () => {
    const target = await prisma.competitor.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: '名前変更対象' } })
    await expect(updateCompetitorService(target.id, HOTEL, { name: '既存の競合1' })).rejects.toMatchObject({ statusCode: 400 })
    expect((await prisma.competitor.findUniqueOrThrow({ where: { id: target.id } })).name).toBe('名前変更対象')
  })
})
