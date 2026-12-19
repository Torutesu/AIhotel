import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// チャネル別・部屋タイプ別・曜日別の内訳 API（#88）の統合テスト。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス abtest）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'abtest'
const TENANT_A = `${PREFIX}-tenant-a`
const TENANT_B = `${PREFIX}-tenant-b`
const HOTEL_A = `${PREFIX}-hotel-a`
const HOTEL_B = `${PREFIX}-hotel-b`
const PASSWORD = 'Test1234'

describeIntegration('分析の内訳 API（#88）', () => {
  let app: Express
  let prisma: PrismaClient
  const tokens: Record<string, string> = {}

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: { in: [TENANT_A, TENANT_B] } }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { in: [TENANT_A, TENANT_B] } } })
  }

  beforeAll(async () => {
    const appModule = await import('../app.js')
    app = appModule.app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()

    const password = await bcrypt.hash(PASSWORD, 10)
    for (const [tenantId, hotelId] of [
      [TENANT_A, HOTEL_A],
      [TENANT_B, HOTEL_B],
    ] as const) {
      await prisma.tenant.create({ data: { id: tenantId, code: tenantId, name: tenantId } })
      await prisma.hotel.create({ data: { id: hotelId, tenantId, name: hotelId, totalRooms: 100, weekendDays: [5, 6] } })
    }
    await prisma.user.createMany({
      data: [
        { email: `${PREFIX}-op@example.com`, password, name: 'o', role: 'OPERATOR', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: `${PREFIX}-b@example.com`, password, name: 'b', role: 'MANAGER', tenantId: TENANT_B, hotelId: HOTEL_B },
      ],
    })

    // 2026-08-07（金）と 08-10（月）の実績、部屋タイプ別・チャネル別の内訳
    const twin = await prisma.roomType.create({
      data: { tenantId: TENANT_A, hotelId: HOTEL_A, name: 'ツイン', code: 'TWN', capacity: 2, count: 60 },
    })
    const single = await prisma.roomType.create({
      data: { tenantId: TENANT_A, hotelId: HOTEL_A, name: 'シングル', code: 'SGL', capacity: 1, count: 40, sortOrder: 1 },
    })
    for (const [date, sold, revenue, twinRooms] of [
      ['2026-08-07', 90, 2_250_000, 60],
      ['2026-08-10', 50, 900_000, 30],
    ] as const) {
      const day = await prisma.dailyData.create({
        data: { tenantId: TENANT_A, hotelId: HOTEL_A, date: new Date(`${date}T00:00:00Z`), soldRooms: sold, totalRevenue: revenue },
      })
      await prisma.dailyRoomData.createMany({
        data: [
          { tenantId: TENANT_A, dailyDataId: day.id, roomTypeId: twin.id, soldRooms: twinRooms, revenue: revenue * 0.7 },
          { tenantId: TENANT_A, dailyDataId: day.id, roomTypeId: single.id, soldRooms: sold - twinRooms, revenue: revenue * 0.3 },
        ],
      })
      await prisma.otaChannelData.createMany({
        data: [
          { tenantId: TENANT_A, hotelId: HOTEL_A, date: new Date(`${date}T00:00:00Z`), channel: '公式', roomsSold: sold / 2, revenue: revenue / 2 },
          { tenantId: TENANT_A, hotelId: HOTEL_A, date: new Date(`${date}T00:00:00Z`), channel: '楽天', roomsSold: sold / 2, revenue: revenue / 2 },
        ],
      })
    }

    for (const [key, email] of [
      ['op', `${PREFIX}-op@example.com`],
      ['b', `${PREFIX}-b@example.com`],
    ]) {
      const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })
      tokens[key] = res.body.data.tokens.accessToken
    }
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  const get = (path: string, token: string) =>
    request(app).get(path).query({ hotelId: HOTEL_A, year: 2026, month: 8 }).set('Authorization', `Bearer ${token}`)

  it('曜日別で室数不明の室料は売上に入れ、ADRの分子には入れない', async () => {
    // 2026-09-07（月）: 30室60万円、2026-09-14（月）: 室数不明・室料30万円
    const dates = ['2026-09-07', '2026-09-14']
    try {
      await prisma.dailyData.create({
        data: { tenantId: TENANT_A, hotelId: HOTEL_A, date: new Date('2026-09-07T00:00:00Z'), soldRooms: 30, totalRevenue: 600_000 },
      })
      await prisma.dailyData.create({
        data: { tenantId: TENANT_A, hotelId: HOTEL_A, date: new Date('2026-09-14T00:00:00Z'), soldRooms: null, totalRevenue: 300_000 },
      })
      const res = await request(app)
        .get('/api/v1/analysis/day-of-week')
        .query({ hotelId: HOTEL_A, year: 2026, month: 9 })
        .set('Authorization', `Bearer ${tokens.op}`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      // 月曜: 2日とも実績日。売上90万・販売室数30。ADRは室数の分かる日だけで 600,000÷30=20,000。REV-Perは室料の分かる2日の販売可能室数で 900,000÷200
      expect(res.body.data.days[1]).toMatchObject({ days: 2, actualDays: 2, soldRooms: 30, revenue: 900_000, occupancy: 0.3, adr: 20_000, revPar: 4_500 })
    } finally {
      await prisma.dailyData.deleteMany({ where: { hotelId: HOTEL_A, date: { in: dates.map((x) => new Date(`${x}T00:00:00Z`)) } } })
    }
  })

  it('チャネル別', async () => {
    const res = await get('/api/v1/analysis/channels', tokens.op)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.channels).toHaveLength(2)
    // 実績のある日 2日 × 100室 に対する稼働率。前年同月の実績は無い
    expect(res.body.data).toMatchObject({ totalRooms: 100, days: 2 })
    expect(res.body.data.channels[0]).toMatchObject({ roomsSold: 70, revenue: 1_575_000, revenueShare: 50, roomsShare: 50, occupancy: 0.35, revenueYoy: null })
  })

  it('部屋タイプ別（実績日数2日 × 室数で稼働率を出す）', async () => {
    const res = await get('/api/v1/analysis/room-types', tokens.op)
    expect(res.status).toBe(200)
    expect(res.body.data.actualDays).toBe(2)
    expect(res.body.data.roomTypes[0]).toMatchObject({ code: 'TWN', soldRooms: 90, occupancy: 0.75, roomsShare: 64.3, revenueShare: 70 })
  })

  it('部屋タイプ別の稼働率はタイプの販売停止を引いた販売可能室数で出す', async () => {
    const twin = await prisma.roomType.findFirstOrThrow({ where: { hotelId: HOTEL_A, code: 'TWN' } })
    await prisma.roomClosure.create({
      data: {
        tenantId: TENANT_A,
        hotelId: HOTEL_A,
        roomTypeId: twin.id,
        startDate: new Date('2026-09-01T00:00:00Z'),
        endDate: new Date('2026-09-02T00:00:00Z'),
        rooms: 30,
      },
    })
    for (const date of ['2026-09-01', '2026-09-02']) {
      const day = await prisma.dailyData.create({
        data: { tenantId: TENANT_A, hotelId: HOTEL_A, date: new Date(`${date}T00:00:00Z`), soldRooms: 30, totalRevenue: 600_000 },
      })
      await prisma.dailyRoomData.create({
        data: { tenantId: TENANT_A, dailyDataId: day.id, roomTypeId: twin.id, soldRooms: 30, revenue: 600_000 },
      })
    }

    const res = await request(app)
      .get('/api/v1/analysis/room-types')
      .query({ hotelId: HOTEL_A, year: 2026, month: 9 })
      .set('Authorization', `Bearer ${tokens.op}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const row = res.body.data.roomTypes.find((type: { code: string }) => type.code === 'TWN')
    expect(row).toMatchObject({ soldRooms: 60, occupancy: 1 })
  })

  it('曜日別（金曜は週末）', async () => {
    const res = await get('/api/v1/analysis/day-of-week', tokens.op)
    expect(res.status).toBe(200)
    expect(res.body.data.days[5]).toMatchObject({ isWeekend: true, days: 1, soldRooms: 90, occupancy: 0.9, adr: 25_000 })
    expect(res.body.data.days[1]).toMatchObject({ isWeekend: false, days: 1, occupancy: 0.5 })
  })

  it('日別パフォーマンスの前年実績に前年の販売可能室数を返す', async () => {
    await prisma.dailyData.create({
      data: {
        tenantId: TENANT_A,
        hotelId: HOTEL_A,
        date: new Date('2025-10-02T00:00:00Z'),
        soldRooms: 60,
        totalRevenue: 600_000,
        occupancy: 1,
        adr: 10_000,
        revPar: 10_000,
        availableRooms: 60,
      },
    })

    const res = await request(app)
      .get('/api/v1/analysis/daily-performance')
      .query({ hotelId: HOTEL_A, year: 2026, month: 10 })
      .set('Authorization', `Bearer ${tokens.op}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const day = res.body.data.days.find((d: { date: string }) => d.date === '2026-10-01')
    expect(day?.lastYear).toMatchObject({ soldRooms: 60, occupancy: 1, availableRooms: 60 })
  })

  it('他テナントは 403', async () => {
    for (const path of ['/api/v1/analysis/channels', '/api/v1/analysis/room-types', '/api/v1/analysis/day-of-week']) {
      expect((await get(path, tokens.b)).status).toBe(403)
    }
  })
  it('廃止客室のみの実績では現役客室の予約を隠さない', async () => {
    const scope = { tenantId: TENANT_A, hotelId: HOTEL_A }
    const active = await prisma.roomType.findFirstOrThrow({where: {...scope, code: 'TWN'}})
    const retired = await prisma.roomType.create({data: {...scope, code: 'OLD', name: '過去客室', isActive: false, count: 1, capacity: 1}})
    const date = new Date('2026-06-02')
    const day = await prisma.dailyData.create({data: {...scope, date, soldRooms: 1}})
    await prisma.dailyRoomData.create({data: {tenantId: TENANT_A, roomTypeId: retired.id, dailyDataId: day.id, soldRooms: 1}})
    await prisma.reservation.create({data: {...scope, checkInDate: date, bookedDate: date, nights: 1, rooms: 3, roomTypeId: active.id, roomTypeCode: active.code}})
    const res = await request(app).get('/api/v1/analysis/room-types')
      .query({hotelId: HOTEL_A, year: 2026, month: 6}).set('Authorization', `Bearer ${tokens.op}`)
    expect(res.status).toBe(200)
    expect(res.body.data.source).toBe('reservations')
    expect(res.body.data.roomTypes).toContainEqual(expect.objectContaining({code: 'TWN', soldRooms: 3}))
  })

})
