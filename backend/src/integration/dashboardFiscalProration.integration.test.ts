import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'
import type { Express } from 'express'
import { generateAccessToken, hashPassword } from '../lib/auth.js'

// 年度累計の予算比で、当月分の予算を経過日数に按分することの確認。
// DATABASE_URL が無ければスキップする。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'dash-fiscal-proration-tenant'
const HOTEL = 'dash-fiscal-proration-hotel'

describeIntegration('ダッシュボードKPIの年度累計予算の按分', () => {
  let prisma: PrismaClient
  let app: Express
  let token: string

  beforeAll(async () => {
    ;({ app } = await import('../app.js'))
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '年度累計按分テスト' } })
    await prisma.hotel.create({
      data: { id: HOTEL, tenantId: TENANT, name: '年度累計按分ホテル', totalRooms: 100, fiscalYearStartMonth: 12 },
    })
    const user = await prisma.user.create({
      data: {
        email: 'dash-fiscal-proration@example.test',
        name: 'Dashboard fiscal proration',
        password: await hashPassword('test-only-password'),
        role: 'ADMIN',
        tenantId: TENANT,
      },
    })
    token = generateAccessToken(user)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.user.deleteMany({ where: { tenantId: TENANT } })
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('当月の予算室数を経過日数で按分し、100%稼働の実績を100%の進捗で出す', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-10T00:00:00Z')) // JST 2026-12-10 09:00
    for (let day = 1; day <= 10; day++) {
      await prisma.dailyData.create({
        data: {
          tenantId: TENANT,
          hotelId: HOTEL,
          date: new Date(Date.UTC(2026, 11, day)),
          soldRooms: 100,
          totalRevenue: 1_000_000,
          availableRooms: 100,
        },
      })
    }
    await prisma.monthlyBudget.create({
      data: { tenantId: TENANT, hotelId: HOTEL, year: 2026, month: 12, budgetRevenue: 31_000_000, budgetRooms: 3_100 },
    })

    const res = await request(app)
      .get('/api/v1/dashboard/kpi')
      .set('Authorization', `Bearer ${token}`)
      .query({ hotelId: HOTEL, year: 2026, month: 12 })

    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.comparison.actualSummary.fiscalYear.occupancyRate).toBe(1)
    // 31日分の予算を10日分に按分すると、予算稼働率も100%。按分しないと3100室 / (100室×10日) = 310%になる
    expect(res.body.data.comparison.fiscalYear.budgetOccupancy).toBe(1)
    expect(res.body.data.comparison.fiscalYear.budgetOccupancyRatio).toBe(1)
    expect(res.body.data.comparison.fiscalYear.budgetRevenue).toBe(10_000_000)
    expect(res.body.data.comparison.fiscalYear.budgetRevenueRatio).toBe(1)
  })
})
