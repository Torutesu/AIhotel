import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { todayJst } from '../lib/date.js'
import { recomputeSimulationService } from '../services/pricingService.js'

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'landing-missing-revenue-tenant'
const HOTEL = 'landing-missing-revenue-hotel'

describeIntegration('月間着地の実績優先', () => {
  let prisma: PrismaClient

  beforeAll(async () => {
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '着地テストテナント' } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: '着地テストホテル', totalRooms: 100 } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('室料が無くても販売室数のある日は、AI予測の室数で置き換えない', async () => {
    const today = todayJst()
    const year = today.getUTCFullYear()
    const month = today.getUTCMonth() + 1
    const date = new Date(Date.UTC(year, month - 1, 1))
    await prisma.dailyData.create({ data: { tenantId: TENANT, hotelId: HOTEL, date, soldRooms: 80, totalRevenue: null } })
    await prisma.aiPriceRecommendation.create({
      data: { tenantId: TENANT, hotelId: HOTEL, date, predictedOccupancy: 0.5, predictedAdr: 10_000, recommendedPrice: 10_000 },
    })

    const result = await recomputeSimulationService(HOTEL, year, month)

    expect(result).toMatchObject({ actualDays: 1, predictedDays: 0 })
    expect(result.simulation).toMatchObject({ projectedRooms: 80, projectedRevenue: null, projectedRevPar: null, projectedAdr: null })
  })
})
