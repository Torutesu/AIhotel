import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

// 月次レポート（F-REP-01/02）の集計テスト。DATABASE_URL が無ければスキップする。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'repmonth-tenant'
const HOTEL = 'repmonth-hotel'

describeIntegration('月次レポートの集計', () => {
  let prisma: PrismaClient
  let buildMonthlyReportData: typeof import('../services/reportsService.js').buildMonthlyReportData

  beforeAll(async () => {
    ;({ buildMonthlyReportData } = await import('../services/reportsService.js'))
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '月次レポートテスト' } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: '月次レポートホテル', totalRooms: 60 } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('室料が無い日も販売室数と稼働率に入れ、ADRとRevPARの分母には入れない', async () => {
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

    const result = await buildMonthlyReportData(HOTEL, 2026, 8)
    expect(result.summary).toMatchObject({
      roomRevenue: 1_800_000,
      soldRooms: 150,
      // 4日とも販売したので稼働率の分母は 60室 × 4日
      occupancyRate: 0.625,
      // ADR・RevPAR は室料の分かる3日だけで出す
      adr: 20_000,
      revPar: 10_000,
      daysWithActuals: 4,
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

    const result = await buildMonthlyReportData(HOTEL, 2026, 9)
    expect(result.summary).toMatchObject({
      roomRevenue: 900_000,
      soldRooms: 30,
      occupancyRate: 0.5,
      // 室数の分からない9/2の室料をADRの分子に入れると30,000円に膨らむ。分かる日だけなら20,000円
      adr: 20_000,
      revPar: 7_500,
      daysWithActuals: 2,
    })
  })
})
