import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'crace-tenant'
const HOTEL = 'crace-hotel'

describeIntegration('競合ホテルの同時作成', () => {
  let prisma: PrismaClient
  let createCompetitorService: typeof import('../services/settingsService.js').createCompetitorService

  beforeAll(async () => {
    ;({ createCompetitorService } = await import('../services/settingsService.js'))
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
})
