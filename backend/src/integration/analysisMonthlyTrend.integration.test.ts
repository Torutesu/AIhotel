import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

// 年間の月次分析（F-ANA-03）の統合テスト。DATABASE_URL が無ければスキップする。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'amtrend-tenant'
const HOTEL = 'amtrend-hotel'

describeIntegration('年間の月次分析', () => {
  let prisma: PrismaClient
  let getMonthlyTrendService: typeof import('../services/analysisService.js').getMonthlyTrendService

  beforeAll(async () => {
    ;({ getMonthlyTrendService } = await import('../services/analysisService.js'))
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '月次分析テスト' } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: '月次分析ホテル', totalRooms: 60 } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('室料が無い日も販売室数と稼働率に入れ、ADRとREV-Perの分母には入れない', async () => {
    for (const [day, soldRooms, totalRevenue] of [
      ['2026-08-01', 30, 600_000],
      ['2026-08-02', 30, 600_000],
      ['2026-08-03', 30, 600_000],
      ['2026-08-04', 60, null],
    ] as const) {
      await prisma.dailyData.create({
        data: { tenantId: TENANT, hotelId: HOTEL, date: new Date(`${day}T00:00:00Z`), soldRooms, totalRevenue },
      })
    }
    // 部屋タイプ明細だけをぶら下げる親行のような、実績値の無い行は稼働率の分母に入れない
    await prisma.dailyData.create({
      data: { tenantId: TENANT, hotelId: HOTEL, date: new Date('2026-08-05T00:00:00Z') },
    })

    const result = await getMonthlyTrendService(HOTEL, 2026)
    expect(result.months[7]).toMatchObject({
      month: 8,
      soldRooms: 150,
      revenue: 1_800_000,
      // 4日とも販売したので稼働率の分母は 60室 × 4日
      occupancy: 0.625,
      // ADR・REV-Per は室料の分かる3日だけで出す
      adr: 20_000,
      revPar: 10_000,
    })
  })

  it('室数の分からない室料はADRの分子に入れない', async () => {
    for (const [day, soldRooms, totalRevenue] of [
      ['2026-09-01', 30, 600_000],
      ['2026-09-02', null, 300_000],
    ] as const) {
      await prisma.dailyData.create({
        data: { tenantId: TENANT, hotelId: HOTEL, date: new Date(`${day}T00:00:00Z`), soldRooms, totalRevenue },
      })
    }

    const result = await getMonthlyTrendService(HOTEL, 2026)
    expect(result.months[8]).toMatchObject({
      month: 9,
      soldRooms: 30,
      revenue: 900_000,
      occupancy: 0.5,
      // 室数の分からない9/2の室料をADRの分子に入れると30,000円に膨らむ。分かる日だけなら20,000円
      adr: 20_000,
      revPar: 7_500,
    })
  })
})
