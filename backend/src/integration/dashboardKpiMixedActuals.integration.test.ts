import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'
import type { Express } from 'express'
import { generateAccessToken, hashPassword } from '../lib/auth.js'

// ダッシュボードの月次KPIで、室料不明でも販売室数の分かる実績日を落とさないことの確認。
// DATABASE_URL が無ければスキップする。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'dash-mixed-tenant'
const HOTEL = 'dash-mixed-hotel'

describeIntegration('ダッシュボードKPIの室料不明日', () => {
  let prisma: PrismaClient
  let app: Express
  let token: string

  beforeAll(async () => {
    ;({ app } = await import('../app.js'))
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: 'ダッシュボードKPIテスト' } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: 'ダッシュボードKPIホテル', totalRooms: 100 } })
    const user = await prisma.user.create({
      data: {
        email: 'dash-mixed@example.test',
        name: 'Dashboard KPI',
        password: await hashPassword('test-only-password'),
        role: 'ADMIN',
        tenantId: TENANT,
      },
    })
    token = generateAccessToken(user)
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.user.deleteMany({ where: { tenantId: TENANT } })
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('販売室数のある日は実績に入れ、ADRとRevPARは室料の分かる日で出す', async () => {
    for (const [day, soldRooms, totalRevenue] of [
      ['2026-08-01', 80, 800_000],
      ['2026-08-02', 20, null],
    ] as const) {
      await prisma.dailyData.create({
        data: { tenantId: TENANT, hotelId: HOTEL, date: new Date(`${day}T00:00:00Z`), soldRooms, totalRevenue, availableRooms: 100 },
      })
    }
    await prisma.monthlyBudget.create({
      data: { tenantId: TENANT, hotelId: HOTEL, year: 2026, month: 8, budgetRevenue: 3_100_000, budgetRooms: 310 },
    })

    const res = await request(app)
      .get('/api/v1/dashboard/kpi')
      .set('Authorization', `Bearer ${token}`)
      .query({ hotelId: HOTEL, year: 2026, month: 8 })

    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.summary).toMatchObject({
      roomRevenue: 800_000,
      soldRooms: 100,
      // 2日とも販売したので稼働率の分母は 100室 × 2日
      occupancyRate: 0.5,
      // ADR・RevPAR は室料の分かる1日だけで出す
      adr: 10_000,
      revPar: 8_000,
      actualDays: 2,
    })
    expect(res.body.data.comparison.actualSummary.fiscalYear).toMatchObject({
      soldRooms: 100,
      occupancyRate: 0.5,
      adr: 10_000,
      revPar: 8_000,
      actualDays: 2,
    })
    expect(res.body.data.dailyTrend.find((d: { date: string }) => d.date === '2026-08-02')).toMatchObject({ isActual: true })
    // 室料の分からない実績日があるのに、分かっている日だけを全実績のように日割予算と比較してはいけない
    expect(res.body.data.budgetBridge).toBeNull()
  })
})
