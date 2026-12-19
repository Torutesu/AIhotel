import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { todayJst } from '../lib/date.js'

// 料金カレンダーの hasActual（結果の出た日の目印）の統合テスト。
// 室数不明で室料だけ分かる実績日も hasActual=true となり、室料が currentRevenue に出ることを確かめる。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス pcact）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'pcact'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`
const PASSWORD = 'Test1234'

describeIntegration('料金カレンダーの実績日の目印（hasActual）', () => {
  let app: Express
  let prisma: PrismaClient
  let token: string
  // 先月の10日・11日（常に結果の出た日で、同じ月に収まる）
  const today = todayJst()
  const prev = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))
  const year = prev.getUTCFullYear()
  const month = prev.getUTCMonth() + 1
  const day1 = `${year}-${String(month).padStart(2, '0')}-10`
  const day2 = `${year}-${String(month).padStart(2, '0')}-11`

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: TENANT }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()
    const password = await bcrypt.hash(PASSWORD, 10)
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: TENANT } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: HOTEL, totalRooms: 100 } })
    // 通常の実績日（30室・60万円）
    await prisma.dailyData.create({
      data: { tenantId: TENANT, hotelId: HOTEL, date: new Date(`${day1}T00:00:00Z`), soldRooms: 30, totalRevenue: 600_000 },
    })
    // 室数不明で室料だけ分かる実績日
    await prisma.dailyData.create({
      data: { tenantId: TENANT, hotelId: HOTEL, date: new Date(`${day2}T00:00:00Z`), soldRooms: null, totalRevenue: 300_000 },
    })
    await prisma.user.create({
      data: { email: `${PREFIX}-manager@example.com`, password, name: 'm', role: 'MANAGER', tenantId: TENANT, hotelId: HOTEL },
    })
    const res = await request(app).post('/api/v1/auth/login').send({ email: `${PREFIX}-manager@example.com`, password: PASSWORD })
    token = res.body.data.tokens.accessToken
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('室数不明で室料だけ分かる日も結果の出た日として返し、室料を現在売上に出す', async () => {
    const res = await request(app)
      .get(`/api/v1/pricing/calendar?hotelId=${HOTEL}&year=${year}&month=${month}`)
      .set('Authorization', `Bearer ${token}`)
    expect(res.status).toBe(200)
    const calendar = res.body.data.calendar as Array<{
      date: string
      hasActual?: boolean | null
      currentRevenue: number | null
      currentRevenueRooms?: number | null
    }>
    const normal = calendar.find((d) => d.date === day1)
    const revenueOnly = calendar.find((d) => d.date === day2)
    const empty = calendar.find((d) => d.date === `${year}-${String(month).padStart(2, '0')}-12`)

    expect(normal?.hasActual).toBe(true)
    expect(normal?.currentRevenue).toBe(600_000)
    expect(normal?.currentRevenueRooms).toBe(30)

    // 室数不明でも室料の分かる日は結果の出た日。室料は現在売上に出し、室数は0（ADRの分子に入れない目印）
    expect(revenueOnly?.hasActual).toBe(true)
    expect(revenueOnly?.currentRevenue).toBe(300_000)
    expect(revenueOnly?.currentRevenueRooms).toBe(0)

    // 実績の無い日は結果の出た日ではない
    expect(empty?.hasActual).toBe(false)
  })
})
