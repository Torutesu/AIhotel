import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { addUtcDays, todayJst } from '../lib/date.js'
import type { DemandForecaster } from '../services/forecast/types.js'

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'frace-tenant'
const HOTEL = 'frace-hotel'

describeIntegration('需要予測の同時再計算', () => {
  let prisma: PrismaClient
  let recomputeForecastService: typeof import('../services/forecast/forecastService.js').recomputeForecastService

  beforeAll(async () => {
    ;({ recomputeForecastService } = await import('../services/forecast/forecastService.js'))
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '予測同時実行テナント' } })
    await prisma.hotel.create({
      data: { id: HOTEL, tenantId: TENANT, name: '予測同時実行ホテル', totalRooms: 100 },
    })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('同時に再計算しても片方だけが失敗せず、同じ日の全体向け推奨は1件だけ残る', async () => {
    const start = todayJst()
    const end = addUtcDays(start, 2)
    const forecasts = Array.from({ length: 3 }, (_, index) => ({
      date: addUtcDays(start, index),
      predictedOccupancy: 0.5,
      demandLevel: 'C' as const,
      recommendedRank: 5,
      recommendedPrice: 25_000,
      predictedAdr: 25_000,
      confidence: 0.8,
      modelVersion: 'race-test',
    }))
    const forecaster: DemandForecaster = { name: 'race-test', forecast: async () => forecasts }

    await expect(
      Promise.all(Array.from({ length: 5 }, () => recomputeForecastService(HOTEL, start, end, forecaster)))
    ).resolves.toHaveLength(5)

    const rows = await prisma.aiPriceRecommendation.findMany({ where: { hotelId: HOTEL, roomTypeId: null } })
    expect(rows).toHaveLength(3)
    expect(new Set(rows.map((row) => row.date.toISOString())).size).toBe(3)
  })
})
