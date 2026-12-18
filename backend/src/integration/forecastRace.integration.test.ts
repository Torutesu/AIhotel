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
  let createPricingLockService: typeof import('../services/pricingService.js').createPricingLockService
  let recomputeSimulationService: typeof import('../services/pricingService.js').recomputeSimulationService

  beforeAll(async () => {
    ;({ recomputeForecastService } = await import('../services/forecast/forecastService.js'))
    ;({ createPricingLockService, recomputeSimulationService } = await import('../services/pricingService.js'))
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

  async function holdAdvisoryLock(key: string) {
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])
    return { lockTx, releaseLock }
  }

  async function waitForAdvisoryLockWaiter(key: string) {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext(${key})
          AND objid = hashtext(${HOTEL})
          AND NOT granted
      `
      if (waiting.length > 0) return
      if (attempt === 99) throw new Error('再計算が advisory lock を待ちませんでした')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  it('再計算はロックを取ってから予測の読み込みを始める', async () => {
    const date = addUtcDays(todayJst(), 20)
    const { lockTx, releaseLock } = await holdAdvisoryLock('forecast-recompute')
    let forecastCalled = false
    const forecaster: DemandForecaster = {
      name: 'forecast-lock-order-test',
      forecast: async () => {
        forecastCalled = true
        return [
          {
            date,
            predictedOccupancy: 0.5,
            demandLevel: 'C' as const,
            recommendedRank: 5,
            recommendedPrice: 25_000,
            predictedAdr: 25_000,
            confidence: 0.8,
            modelVersion: 'forecast-lock-order-test',
          },
        ]
      },
    }
    const recomputing = recomputeForecastService(HOTEL, date, date, forecaster)
    try {
      await waitForAdvisoryLockWaiter('forecast-recompute')
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(forecastCalled).toBe(false)
    } finally {
      releaseLock()
    }
    await expect(recomputing).resolves.toMatchObject({ count: 1 })
    expect(forecastCalled).toBe(true)
    await expect(lockTx).resolves.toBeUndefined()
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

    const rows = await prisma.aiPriceRecommendation.findMany({ where: { hotelId: HOTEL, roomTypeId: null, date: { gte: start, lte: end } } })
    expect(rows).toHaveLength(3)
    expect(new Set(rows.map((row) => row.date.toISOString())).size).toBe(3)
  })

  it('再計算の計算中に登録された固定期間も書き換え対象から外す', async () => {
    const date = addUtcDays(todayJst(), 10)
    let releaseForecast!: () => void
    let markStarted!: () => void
    const forecastGate = new Promise<void>((resolve) => { releaseForecast = resolve })
    const forecastStarted = new Promise<void>((resolve) => { markStarted = resolve })
    const forecaster: DemandForecaster = {
      name: 'lock-race-test',
      forecast: async () => {
        markStarted()
        await forecastGate
        return [
          {
            date,
            predictedOccupancy: 0.5,
            demandLevel: 'C' as const,
            recommendedRank: 5,
            recommendedPrice: 25_000,
            predictedAdr: 25_000,
            confidence: 0.8,
            modelVersion: 'lock-race-test',
          },
        ]
      },
    }

    const recomputing = recomputeForecastService(HOTEL, date, date, forecaster)
    await forecastStarted
    await createPricingLockService({ hotelId: HOTEL, startDate: date, endDate: date, reason: '同時登録の確認' }, 'test-user')
    releaseForecast()

    await expect(recomputing).resolves.toMatchObject({ count: 0, lockedDays: 1 })
    expect(await prisma.aiPriceRecommendation.count({ where: { hotelId: HOTEL, roomTypeId: null, date } })).toBe(0)
  })

  it('着地シミュレーションの再計算は同じ鍵を待ってから読み直す', async () => {
    const today = todayJst()
    const year = today.getUTCFullYear()
    const month = today.getUTCMonth() + 1
    const { lockTx, releaseLock } = await holdAdvisoryLock('simulation-recompute')
    let settled = false
    const recomputing = recomputeSimulationService(HOTEL, year, month).then((result) => {
      settled = true
      return result
    })
    try {
      await waitForAdvisoryLockWaiter('simulation-recompute')
      expect(settled).toBe(false)
      await prisma.dailyData.create({
        data: {
          tenantId: TENANT,
          hotelId: HOTEL,
          date: new Date(Date.UTC(year, month - 1, 1)),
          soldRooms: 2,
          totalRevenue: 20_000,
        },
      })
    } finally {
      releaseLock()
    }
    await expect(recomputing).resolves.toMatchObject({ actualDays: 1 })
    await expect(lockTx).resolves.toBeUndefined()
  })
})
