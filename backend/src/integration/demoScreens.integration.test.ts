import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { addUtcDays, todayJst } from '../lib/date.js'

// 2026-10 のデモ画面の修正で足した API。
//   - 料金カレンダー: 日割り予算・オンハンド・想定売上・日のタイプ（日のモデル）とその推移
//   - ブッキングカーブ: 前年同曜日の参考カーブ・日割り予算・AI の予測
//   - 日別パフォーマンス: 実績と日割り予算・AI の予測・前年同曜日
//   - イベントの取り込み・周辺の新規ホテル（登録・取り込み・権限・テナント分離・監査ログ）
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス dstest）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'dstest'
const TENANT_A = `${PREFIX}-tenant-a`
const TENANT_B = `${PREFIX}-tenant-b`
const HOTEL_A = `${PREFIX}-hotel-a`
const HOTEL_B = `${PREFIX}-hotel-b`
const PASSWORD = 'Test1234'
const EMAILS = {
  manager: `${PREFIX}-manager@example.com`,
  operator: `${PREFIX}-operator@example.com`,
  otherManager: `${PREFIX}-manager-b@example.com`,
}
const TOTAL_ROOMS = 100
// 部屋タイプ（料金カレンダーのタイプ切り替え — 2026-10-24）
const ROOM_TYPE_A1 = `${PREFIX}-rt-a1`
const ROOM_TYPE_A2 = `${PREFIX}-rt-a2`
const ROOM_TYPE_B = `${PREFIX}-rt-b`

describeIntegration('デモ画面の修正で足した API（2026-10）', () => {
  let app: Express
  let prisma: PrismaClient
  const tokens: Record<string, string> = {}
  const today = todayJst()
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  // 来月（全日がこれから）と先月（全日が結果あり）
  const next = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 1))
  const prev = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1))
  const daysIn = (first: Date) => new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()
  const monthDays = (first: Date) => Array.from({ length: daysIn(first) }, (_, i) => addUtcDays(first, i))
  const ly = (d: Date) => addUtcDays(d, -364)
  // 来月の15日を見る日にする
  const target = addUtcDays(next, 14)
  const targetLead = Math.round((target.getTime() - today.getTime()) / 86_400_000)

  const get = (path: string, token: string, query: Record<string, string | number> = {}) =>
    request(app).get(path).query(query).set('Authorization', `Bearer ${token}`)
  const post = (path: string, token: string, body: unknown) =>
    request(app).post(path).set('Authorization', `Bearer ${token}`).send(body as object)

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
      await prisma.hotel.create({ data: { id: hotelId, tenantId, name: hotelId, totalRooms: TOTAL_ROOMS } })
    }
    await prisma.user.createMany({
      data: [
        { email: EMAILS.manager, password, name: 'm', role: 'MANAGER', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.operator, password, name: 'o', role: 'OPERATOR', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.otherManager, password, name: 'b', role: 'MANAGER', tenantId: TENANT_B, hotelId: HOTEL_B },
      ],
    })

    const base = { tenantId: TENANT_A, hotelId: HOTEL_A }
    // 来月・先月の予算（室数は 月の日数 × 50室、ADR 10,000円）
    for (const first of [next, prev]) {
      const rooms = daysIn(first) * 50
      await prisma.monthlyBudget.create({
        data: {
          ...base,
          year: first.getUTCFullYear(),
          month: first.getUTCMonth() + 1,
          budgetRooms: rooms,
          budgetAdr: 10_000,
          budgetRevenue: rooms * 10_000,
        },
      })
    }
    // 前年同曜日の実績: 来月・先月とも、前年同曜日の販売室数は 15日だけ 80室、それ以外は 40室
    const lastYearRows = [...monthDays(next), ...monthDays(prev)].map((d) => ({
      ...base,
      date: ly(d),
      soldRooms: d.getUTCDate() === 15 ? 80 : 40,
      occupancy: d.getUTCDate() === 15 ? 0.8 : 0.4,
      adr: 9_000,
      revPar: 3_600,
      totalRevenue: (d.getUTCDate() === 15 ? 80 : 40) * 9_000,
    }))
    await prisma.dailyData.createMany({ data: lastYearRows })
    // 先月の実績: 60室・ADR 12,000円
    await prisma.dailyData.createMany({
      data: monthDays(prev).map((d) => ({ ...base, date: d, soldRooms: 60, occupancy: 0.6, adr: 12_000, revPar: 7_200, totalRevenue: 720_000 })),
    })
    // 部屋タイプ: A1 60室・A2 40室。先月の実績の内訳は A1 40室 440,000円（ADR 11,000）・A2 20室 280,000円（ADR 14,000）
    await prisma.roomType.createMany({
      data: [
        { ...base, id: ROOM_TYPE_A1, name: 'タイプA1', code: 'A1', capacity: 1, count: 60, sortOrder: 1 },
        { ...base, id: ROOM_TYPE_A2, name: 'タイプA2', code: 'A2', capacity: 2, count: 40, sortOrder: 2 },
        { tenantId: TENANT_B, hotelId: HOTEL_B, id: ROOM_TYPE_B, name: 'タイプB', code: 'B', capacity: 1, count: 100 },
      ],
    })
    const prevDaily = await prisma.dailyData.findMany({ where: { hotelId: HOTEL_A, date: { gte: prev, lt: next } }, select: { id: true, date: true } })
    await prisma.dailyRoomData.createMany({
      data: prevDaily
        .filter((d) => d.date < today)
        .flatMap((d) => [
          { tenantId: TENANT_A, dailyDataId: d.id, roomTypeId: ROOM_TYPE_A1, soldRooms: 40, revenue: 440_000 },
          { tenantId: TENANT_A, dailyDataId: d.id, roomTypeId: ROOM_TYPE_A2, soldRooms: 20, revenue: 280_000 },
        ]),
    })
    // AI の予測（来月・先月とも 予測稼働率 70%・予測ADR 11,000円）
    await prisma.aiPriceRecommendation.createMany({
      data: [...monthDays(next), ...monthDays(prev)].map((d) => ({
        ...base,
        date: d,
        predictedOccupancy: 0.7,
        predictedAdr: 11_000,
        recommendedRank: 20,
        recommendedPrice: 12_000,
        demandLevel: 'C' as const,
        confidence: 0.8,
        modelVersion: 'test',
      })),
    })
    // 見る日（来月15日）の予約積上: 90日前（来る前なら）と今日。前年同曜日は 90日前と今日と同じ残日数
    const curve = [
      { stayDate: target, daysBefore: targetLead, roomsBooked: 36 },
      { stayDate: ly(target), daysBefore: targetLead, roomsBooked: 30 },
      { stayDate: ly(target), daysBefore: 0, roomsBooked: 80 },
    ]
    if (targetLead < 90) {
      curve.push({ stayDate: target, daysBefore: 90, roomsBooked: 10 }, { stayDate: ly(target), daysBefore: 90, roomsBooked: 10 })
    }
    await prisma.bookingCurveData.createMany({ data: curve.map((c) => ({ ...base, ...c })) })

    for (const [key, email] of Object.entries(EMAILS)) {
      const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })
      tokens[key] = res.body.data.tokens.accessToken
    }
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  describe('料金カレンダー（DP02 / DP03 / DP04）', () => {
    it('3か月以内の月は予算を AI の予測売上の比で日に配り、ADR は月の値にする（D-13）', async () => {
      const res = await get('/api/v1/pricing/calendar', tokens.operator, { hotelId: HOTEL_A, year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data.totalRooms).toBe(TOTAL_ROOMS)
      const days = res.body.data.calendar as Array<Record<string, number | string | null>>
      // 来月はどの日も予測が同じ（稼働 70%・ADR 11,000円）→ 月の予算 50室 × 日数を均等に配る
      // （前年同曜日の比で配るのは、AI の予測が揃っていない月 — dailyBudget.integration.test.ts）
      const day15 = days[14]
      expect(day15.budgetSource).toBe('ai')
      expect(day15.budgetRooms).toBe(50)
      expect(day15.budgetAdr).toBe(10_000)
      expect(day15.budgetRevenue).toBe(500_000)
      expect(day15.budgetOccupancy).toBeCloseTo(50 / TOTAL_ROOMS, 2)
      // 想定売上 = 70室 × 11,000円
      expect(day15.expectedRevenue).toBe(770_000)
    })

    it('先の日はオンハンド（今の予約室数）と日のタイプ（日のモデル）・推移を返す', async () => {
      const res = await get('/api/v1/pricing/calendar', tokens.operator, { hotelId: HOTEL_A, year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 })
      const day15 = res.body.data.calendar[14]
      expect(day15.onHandRooms).toBe(36)
      expect(day15.currentOccupancy).toBe(0.36)
      expect(day15.currentRevenue).toBeNull()
      // 過去の結果（前年 40%・80%、先月 60%）から区分ごとに型を作り、今の予約の入り方に近い型にする
      expect(day15.dayType).toMatch(/^(平日|週末|特日)[A-D]型$/)
      expect(['occupancy', 'balanced', 'adr']).toContain(day15.dayTypeModel)
      expect(typeof day15.dayTypeTypicalOccupancy).toBe('number')
      if (targetLead < 90) {
        expect(day15.dayTypeHistory[0]).toMatchObject({ daysBefore: 90, otbRooms: 10 })
      }
    })

    it('結果の出た日は結果で型を決め、推移は 90日前〜当日', async () => {
      const res = await get('/api/v1/pricing/calendar', tokens.operator, { hotelId: HOTEL_A, year: prev.getUTCFullYear(), month: prev.getUTCMonth() + 1 })
      const day = res.body.data.calendar[0]
      expect(day).toMatchObject({ onHandRooms: 60, currentOccupancy: 0.6, currentRevenue: 720_000 })
      // 結果 60% はどの区分でも稼働の高いほうの群 → A型
      expect(day.dayType).toMatch(/^(平日|週末|特日)A型$/)
      expect(day.dayTypeHistory.map((h: { daysBefore: number }) => h.daysBefore)).toEqual([90, 60, 30, 14, 7, 3, 1, 0])
    })

    it('タイプを選ぶとそのタイプの数値を返す（結果はタイプ別の実績、AI の想定値は過去の販売構成と単価の比で配分、予算は持たない）', async () => {
      const prevRes = await get('/api/v1/pricing/calendar', tokens.operator, {
        hotelId: HOTEL_A,
        year: prev.getUTCFullYear(),
        month: prev.getUTCMonth() + 1,
        roomTypeId: ROOM_TYPE_A2,
      })
      expect(prevRes.status, JSON.stringify(prevRes.body)).toBe(200)
      expect(prevRes.body.data.totalRooms).toBe(40)
      expect(prevRes.body.data.roomType).toEqual({ id: ROOM_TYPE_A2, name: 'タイプA2', count: 40 })
      expect(prevRes.body.data.calendar[0]).toMatchObject({
        onHandRooms: 20,
        currentOccupancy: 0.5,
        onHandAdr: 14_000,
        currentRevenue: 280_000,
        budgetRooms: null,
        budgetAdr: null,
        budgetRevenue: null,
        budgetOccupancy: null,
      })

      const activeRank = await prisma.priceRank.create({
        data: { hotelId: HOTEL_A, tenantId: TENANT_A, rank: 20, label: 'R20', price1P: 11000, price2P: 22000 },
      })
      const nextRes = await get('/api/v1/pricing/calendar', tokens.operator, {
        hotelId: HOTEL_A,
        year: next.getUTCFullYear(),
        month: next.getUTCMonth() + 1,
        roomTypeId: ROOM_TYPE_A2,
      })
      const all = await get('/api/v1/pricing/calendar', tokens.operator, { hotelId: HOTEL_A, year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 })
      await prisma.priceRank.delete({ where: { id: activeRank.id } })
      expect(all.body.data.roomType).toBeNull()
      const day15 = nextRes.body.data.calendar[14]
      // 予測 70室 × 販売構成 20/60 = 23室 ÷ 40室、ADR は 11,000 × (14,000 ÷ 12,000)
      expect(day15).toMatchObject({
        onHandRooms: null,
        currentOccupancy: null,
        predictedOccupancy: 0.575,
        predictedAdr: 12_833,
        expectedRevenue: Math.round(23 * 11_000 * (14_000 / 12_000)),
        budgetRooms: null,
        recommendedRank: 20,
      })
      // 日のタイプは共通。需要水準はタイプ別の予測稼働率57.5%なのでD（CLIENT-Q4）。
      expect(day15.dayType).toBe(all.body.data.calendar[14].dayType)
      expect(day15.demandLevel).toBe('D')
    })

    it('他ホテル（他テナント）の部屋タイプ・形式の不正な ID は受け付けない', async () => {
      const query = { hotelId: HOTEL_A, year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 }
      const other = await get('/api/v1/pricing/calendar', tokens.operator, { ...query, roomTypeId: ROOM_TYPE_B })
      expect(other.status).toBe(404)
      const invalid = await get('/api/v1/pricing/calendar', tokens.operator, { ...query, roomTypeId: 'bad id!' })
      expect(invalid.status).toBe(400)
    })

    it('過去の実績が無いホテルは型を作らない（日のタイプは null）', async () => {
      const res = await get('/api/v1/pricing/calendar', tokens.otherManager, { hotelId: HOTEL_B, year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data.calendar.every((d: { dayType: string | null }) => d.dayType === null)).toBe(true)
    })
  })

  describe('日のAI分析（PDF b01・b03）', () => {
    it('日のタイプと推移・型の典型カーブ・同じタイプの日（5日まで）・その日のイベントを返す', async () => {
      const event = await prisma.event.create({
        data: { tenantId: TENANT_A, hotelId: HOTEL_A, name: '港まつり（分析）', type: 'festival', startDate: target, endDate: target, expectedImpact: 'high' },
      })
      try {
        const res = await get('/api/v1/pricing/day-insight', tokens.operator, { hotelId: HOTEL_A, date: iso(target) })
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        const data = res.body.data
        expect(data.dayType.name).toMatch(/^(平日|週末|特日)[A-D]型$/)
        // 価格戦略の「日のタイプに合わせて重みを寄せる」が有効か（AI が優先モデルを使っているか）
        expect(typeof data.modelApplied).toBe('boolean')
        expect(data.typeProfile.name).toBe(data.dayType.name)
        expect(Array.isArray(data.typeProfile.referenceCurve)).toBe(true)
        expect(data.categoryTypes.length).toBeGreaterThan(0)
        expect(data.similarDays.length).toBeLessThanOrEqual(5)
        for (const d of data.similarDays) expect(d.dayType).toBe(data.dayType.name)
        expect(data.events.map((e: { name: string }) => e.name)).toEqual(['港まつり（分析）'])
        // 天候は外部データの取り込み前
        expect(data.weather).toBeNull()
      } finally {
        await prisma.event.delete({ where: { id: event.id } })
      }
    })

    it('日単位のシミュレーションは優先モデル3つと AI の推奨を返し、ランクを指定するとその試算も返す（保存しない）', async () => {
      await prisma.priceRank.createMany({
        data: Array.from({ length: 30 }, (_, i) => ({ tenantId: TENANT_A, hotelId: HOTEL_A, rank: i + 1, label: `R${i + 1}`, price1P: 6_000 + i * 500, price2P: 10_000 + i * 800 })),
      })
      const before = await prisma.aiPriceRecommendation.findMany({ where: { hotelId: HOTEL_A, date: target } })
      try {
        const res = await get('/api/v1/pricing/day-simulation', tokens.operator, { hotelId: HOTEL_A, date: iso(target), rank: 25 })
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        const data = res.body.data
        expect(data.options.map((o: { model: string }) => o.model)).toEqual(['occupancy', 'balanced', 'adr'])
        expect(data.elasticity).toBe(1)
        expect(data.base.rooms).toBeGreaterThanOrEqual(data.otbRooms ?? 0)
        expect(data.manual).toMatchObject({ model: 'manual', rank: 25, price: 18_000 })
        // 推奨は保存しない
        expect(await prisma.aiPriceRecommendation.findMany({ where: { hotelId: HOTEL_A, date: target } })).toEqual(before)
      } finally {
        await prisma.priceRank.deleteMany({ where: { hotelId: HOTEL_A } })
      }
    })

    it('過去の日は試算できず、登録の無いランクは 400、他テナントは 403', async () => {
      expect((await get('/api/v1/pricing/day-simulation', tokens.operator, { hotelId: HOTEL_A, date: iso(prev) })).status).toBe(400)
      expect((await get('/api/v1/pricing/day-simulation', tokens.operator, { hotelId: HOTEL_A, date: iso(target), rank: 39 })).status).toBe(400)
      expect((await get('/api/v1/pricing/day-insight', tokens.otherManager, { hotelId: HOTEL_A, date: iso(target) })).status).toBe(403)
      expect((await get('/api/v1/pricing/day-simulation', tokens.otherManager, { hotelId: HOTEL_A, date: iso(target) })).status).toBe(403)
    })
  })

  describe('ブッキングカーブ（ダッシュボードの月間BCグラフ）', () => {
    it('前年同曜日の参考カーブ・日割り予算・AI の予測を返す', async () => {
      const res = await get('/api/v1/daily/booking-curve', tokens.operator, { hotelId: HOTEL_A, date: iso(target) })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const data = res.body.data
      expect(data.points.map((p: { roomsBooked: number }) => p.roomsBooked).at(-1)).toBe(36)
      expect(data.reference.date).toBe(iso(ly(target)))
      expect(data.reference.points.at(-1)).toMatchObject({ daysBefore: 0, roomsBooked: 80 })
      expect(data.reference.finalRooms).toBe(80)
      expect(data.budget.adr).toBe(10_000)
      expect(data.prediction).toEqual({ occupancy: 0.7, rooms: 70, adr: 11_000 })
      expect(data.actual).toBeNull()
    })

    it('前年同曜日が特殊日なら参考カーブを出さない', async () => {
      const special = await prisma.event.create({
        data: { tenantId: TENANT_A, hotelId: HOTEL_A, name: '前年の台風', type: 'weather', startDate: ly(target), endDate: ly(target), excludeFromHistory: true },
      })
      const res = await get('/api/v1/daily/booking-curve', tokens.operator, { hotelId: HOTEL_A, date: iso(target) })
      expect(res.body.data.reference.points).toEqual([])
      expect(res.body.data.reference.finalRooms).toBeNull()
      await prisma.event.delete({ where: { id: special.id } })
    })
  })

  describe('日別パフォーマンス', () => {
    it('実績と、日割り予算・AI の予測・前年同曜日を日ごとに返す', async () => {
      const res = await get('/api/v1/analysis/daily-performance', tokens.operator, { hotelId: HOTEL_A, year: prev.getUTCFullYear(), month: prev.getUTCMonth() + 1 })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data.days).toHaveLength(daysIn(prev))
      const day = res.body.data.days[0]
      expect(day.actual).toEqual({ soldRooms: 60, occupancy: 0.6, adr: 12_000, revPar: 7_200, revenue: 720_000 })
      expect(day.ai).toEqual({ soldRooms: 70, occupancy: 0.7, adr: 11_000, revPar: 7_700, revenue: 770_000 })
      expect(day.lastYearDate).toBe(iso(ly(prev)))
      expect(day.lastYear).toMatchObject({ soldRooms: 40, adr: 9_000, revenue: 360_000 })
      expect(day.budget.adr).toBe(10_000)
    })

    it('月のグラフ: 月の予約の積み上がりと、予算・AI の予測・前年同曜日の合計を返す', async () => {
      const res = await get('/api/v1/analysis/month-pace', tokens.operator, { hotelId: HOTEL_A, year: prev.getUTCFullYear(), month: prev.getUTCMonth() + 1 })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const n = daysIn(prev)
      const data = res.body.data
      expect(data).toMatchObject({ totalRooms: TOTAL_ROOMS, days: n, budgetRooms: 50 * n, aiRooms: 70 * n })
      expect(data.budgetOccupancy).toBe(0.5)
      // 先月の宿泊日には予約積上の記録が無く結果だけ → 結果（0日前）だけが出る
      expect(data.points).toEqual([
        { daysBefore: 0, rooms: 60 * n, occupancy: 0.6, comparableRooms: 60 * n, lastYearRooms: 40 * (n - 1) + 80 },
      ])
      expect((await get('/api/v1/analysis/month-pace', tokens.otherManager, { hotelId: HOTEL_A, year: prev.getUTCFullYear(), month: prev.getUTCMonth() + 1 })).status).toBe(403)
    })

    it('月のグラフ: 販売停止がある月は予約の稼働率を販売可能室数で割る', async () => {
      const closure = await prisma.roomClosure.create({
        data: { tenantId: TENANT_A, hotelId: HOTEL_A, startDate: prev, endDate: addUtcDays(next, -1), rooms: 20, reason: 'test' },
      })
      const res = await get('/api/v1/analysis/month-pace', tokens.operator, { hotelId: HOTEL_A, year: prev.getUTCFullYear(), month: prev.getUTCMonth() + 1 })
      await prisma.roomClosure.delete({ where: { id: closure.id } })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const n = daysIn(prev)
      expect(res.body.data.points).toEqual([
        { daysBefore: 0, rooms: 60 * n, occupancy: 0.75, comparableRooms: 60 * n, lastYearRooms: 40 * (n - 1) + 80 },
      ])
    })

    it('先の日は予約実数（今の予約室数）を返す（PDF c分析01実績推移2 — 未来は予約実数と AI 想定値を分けて表示）', async () => {
      const res = await get('/api/v1/analysis/daily-performance', tokens.operator, { hotelId: HOTEL_A, year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 })
      const day15 = res.body.data.days[14]
      expect(day15.actual).toBeNull()
      expect(day15.onHand).toEqual({ soldRooms: 36, occupancy: 0.36, adr: null, revPar: null, revenue: null, revenueRooms: null })
      // 予約積上の記録の無い日は予約実数なし
      expect(res.body.data.days[0].onHand).toBeNull()
    })

    it('曜日別・日のタイプ別: 当月以降は実績＋予約で数え、前年同曜日の実績も返す', async () => {
      const dow = await get('/api/v1/analysis/day-of-week', tokens.operator, { hotelId: HOTEL_A, year: next.getUTCFullYear(), month: next.getUTCMonth() + 1 })
      expect(dow.status, JSON.stringify(dow.body)).toBe(200)
      const targetRow = dow.body.data.days.find((r: { dayOfWeek: number }) => r.dayOfWeek === target.getUTCDay())
      expect(targetRow).toMatchObject({ days: 1, actualDays: 0, soldRooms: 36, onHandRooms: 36 })
      expect(targetRow.dates).toEqual([iso(target)])
      expect(targetRow.lastYear).toMatchObject({ days: 1, soldRooms: 80 })

      const byType = await get('/api/v1/analysis/day-type', tokens.operator, { hotelId: HOTEL_A, year: prev.getUTCFullYear(), month: prev.getUTCMonth() + 1 })
      expect(byType.status, JSON.stringify(byType.body)).toBe(200)
      const types = byType.body.data.types as Array<{ dayType: string; days: number; dates: string[]; soldRooms: number }>
      expect(types.length).toBeGreaterThan(0)
      for (const t of types) expect(t.dayType).toMatch(/^(平日|週末|特日)[A-D]型$/)
      // 先月は全日が結果（60室）→ どの日もどれかの型に入り、日数の合計は月の日数
      expect(types.reduce((a, t) => a + t.days, 0) + byType.body.data.untypedDays).toBe(daysIn(prev))
      expect(types.reduce((a, t) => a + t.soldRooms, 0)).toBe(60 * (daysIn(prev) - byType.body.data.untypedDays))
      expect((await get('/api/v1/analysis/day-type', tokens.otherManager, { hotelId: HOTEL_A, year: prev.getUTCFullYear(), month: prev.getUTCMonth() + 1 })).status).toBe(403)
    })

    it('他テナントは 403', async () => {
      const res = await get('/api/v1/analysis/daily-performance', tokens.otherManager, { hotelId: HOTEL_A, year: prev.getUTCFullYear(), month: prev.getUTCMonth() + 1 })
      expect(res.status).toBe(403)
    })
  })

  describe('イベントの取り込み（外部需要動向）', () => {
    const rows = [
      { name: '花火大会', type: 'festival', startDate: iso(addUtcDays(today, 10)), endDate: iso(addUtcDays(today, 10)), expectedImpact: 'high' },
      { name: '学会', type: 'conference', startDate: iso(addUtcDays(today, 20)), endDate: iso(addUtcDays(today, 22)), location: '国際会議場' },
    ]

    it('確認（dryRun）では書き込まず、取り込むと登録し、同じ行を取り込み直すと上書きする', async () => {
      const dry = await post('/api/v1/events/import', tokens.manager, { hotelId: HOTEL_A, dryRun: true, rows })
      expect(dry.status, JSON.stringify(dry.body)).toBe(200)
      expect(dry.body.data).toMatchObject({ dryRun: true, total: 2, created: 2, updated: 0 })
      expect(dry.body.data.tenantId).toBeUndefined()
      expect(await prisma.event.count({ where: { hotelId: HOTEL_A } })).toBe(0)

      const done = await post('/api/v1/events/import', tokens.manager, { hotelId: HOTEL_A, rows })
      expect(done.body.data).toMatchObject({ dryRun: false, created: 2, updated: 0, startDate: rows[0].startDate, endDate: rows[1].endDate })
      expect(await prisma.event.count({ where: { hotelId: HOTEL_A } })).toBe(2)

      const again = await post('/api/v1/events/import', tokens.manager, {
        hotelId: HOTEL_A,
        rows: [{ ...rows[0], expectedImpact: 'low', description: '雨天中止' }],
      })
      expect(again.body.data).toMatchObject({ created: 0, updated: 1 })
      const updated = await prisma.event.findFirst({ where: { hotelId: HOTEL_A, name: '花火大会' } })
      expect(updated).toMatchObject({ expectedImpact: 'low', description: '雨天中止' })
      expect(await prisma.event.count({ where: { hotelId: HOTEL_A } })).toBe(2)
      expect(await prisma.auditLog.count({ where: { tenantId: TENANT_A, entity: 'Event' } })).toBe(2)
    })

    it('画面から登録した名前の前後の空白は詰めて保存し、取り込みの「同じ名前」と照合できる', async () => {
      const date = iso(addUtcDays(today, 40))
      const created = await post('/api/v1/events', tokens.operator, { hotelId: HOTEL_A, name: ' 港まつり ', type: 'festival', startDate: date, endDate: date })
      expect(created.body.data.name).toBe('港まつり')
      const res = await post('/api/v1/events/import', tokens.manager, { hotelId: HOTEL_A, dryRun: true, rows: [{ name: '港まつり', type: 'festival', startDate: date, endDate: date }] })
      expect(res.body.data).toMatchObject({ created: 0, updated: 1 })
      await prisma.event.deleteMany({ where: { hotelId: HOTEL_A, name: '港まつり' } })
    })

    it('1行でも不正なら何も書かず、行番号つきのエラーを返す', async () => {
      const res = await post('/api/v1/events/import', tokens.manager, {
        hotelId: HOTEL_A,
        rows: [
          { name: '新規', type: 'other', startDate: iso(addUtcDays(today, 5)), endDate: iso(addUtcDays(today, 5)) },
          { name: '逆転', type: 'other', startDate: iso(addUtcDays(today, 9)), endDate: iso(addUtcDays(today, 8)) },
          { name: '新規', type: 'other', startDate: iso(addUtcDays(today, 5)), endDate: iso(addUtcDays(today, 6)) },
        ],
      })
      expect(res.status).toBe(400)
      expect(res.body.errors.map((e: { field: string }) => e.field)).toEqual(['rows.1.endDate', 'rows.2.name'])
      expect(await prisma.event.count({ where: { hotelId: HOTEL_A, name: '新規' } })).toBe(0)
    })

    it('オペレーターと他テナントは取り込めない', async () => {
      expect((await post('/api/v1/events/import', tokens.operator, { hotelId: HOTEL_A, rows })).status).toBe(403)
      expect((await post('/api/v1/events/import', tokens.otherManager, { hotelId: HOTEL_A, rows })).status).toBe(403)
    })
  })

  describe('周辺の新規ホテル（外部需要動向）', () => {
    let id = ''

    it('マネージャーは登録・更新・削除でき、監査ログに残る', async () => {
      const created = await post('/api/v1/new-hotels', tokens.manager, {
        hotelId: HOTEL_A,
        name: 'ホテル駅前新館',
        openingDate: iso(addUtcDays(today, 60)),
        rooms: 180,
        category: 'ビジネス',
        distanceKm: 0.8,
        expectedImpact: 'high',
      })
      expect(created.status, JSON.stringify(created.body)).toBe(201)
      id = created.body.data.id

      const list = await get('/api/v1/new-hotels', tokens.operator, { hotelId: HOTEL_A })
      expect(list.status).toBe(200)
      expect(list.body.data).toHaveLength(1)
      expect(list.body.data[0]).toMatchObject({ name: 'ホテル駅前新館', rooms: 180, distanceKm: 0.8 })

      const updated = await request(app)
        .put(`/api/v1/new-hotels/${id}`)
        .query({ hotelId: HOTEL_A })
        .set('Authorization', `Bearer ${tokens.manager}`)
        .send({ rooms: 200, notes: '客室数を訂正' })
      expect(updated.status, JSON.stringify(updated.body)).toBe(200)
      expect(updated.body.data).toMatchObject({ rooms: 200, notes: '客室数を訂正' })
      expect(await prisma.auditLog.count({ where: { tenantId: TENANT_A, entity: 'NewHotelOpening' } })).toBe(2)
    })

    it('同じ名前・同じ開業日は登録できず（409）、空の更新は 400', async () => {
      const dup = await post('/api/v1/new-hotels', tokens.manager, { hotelId: HOTEL_A, name: 'ホテル駅前新館', openingDate: iso(addUtcDays(today, 60)) })
      expect(dup.status).toBe(409)
      expect(dup.body.error).toBe('同じ名前・同じ開業日の新規ホテルが既に登録されています')
      const empty = await request(app).put(`/api/v1/new-hotels/${id}`).query({ hotelId: HOTEL_A }).set('Authorization', `Bearer ${tokens.manager}`).send({})
      expect(empty.status).toBe(400)
    })

    it('オペレーターは変更できず、他テナントは見ることも変えることもできない', async () => {
      expect((await post('/api/v1/new-hotels', tokens.operator, { hotelId: HOTEL_A, name: 'x', openingDate: iso(today) })).status).toBe(403)
      expect((await get('/api/v1/new-hotels', tokens.otherManager, { hotelId: HOTEL_A })).status).toBe(403)
      // 自分のホテルを指定しても、他テナントの行は消せない
      const other = await request(app)
        .delete(`/api/v1/new-hotels/${id}`)
        .query({ hotelId: HOTEL_B })
        .set('Authorization', `Bearer ${tokens.otherManager}`)
      expect(other.status).toBe(404)
      expect(await prisma.newHotelOpening.count({ where: { id } })).toBe(1)
    })

    it('取り込みは同じ名前・同じ開業日を上書きし、不正な行があれば何も書かない', async () => {
      const rows = [
        { name: 'ホテル駅前新館', openingDate: iso(addUtcDays(today, 60)), rooms: 210 },
        { name: 'リゾート南', openingDate: iso(addUtcDays(today, 120)), category: 'リゾート', expectedImpact: 'medium' },
      ]
      const dry = await post('/api/v1/new-hotels/import', tokens.manager, { hotelId: HOTEL_A, dryRun: true, rows })
      expect(dry.body.data).toMatchObject({ dryRun: true, total: 2, created: 1, updated: 1 })
      const done = await post('/api/v1/new-hotels/import', tokens.manager, { hotelId: HOTEL_A, rows })
      expect(done.status).toBe(200)
      expect(await prisma.newHotelOpening.count({ where: { hotelId: HOTEL_A } })).toBe(2)
      expect((await prisma.newHotelOpening.findUnique({ where: { id } }))?.rooms).toBe(210)

      const bad = await post('/api/v1/new-hotels/import', tokens.manager, {
        hotelId: HOTEL_A,
        rows: [{ name: '追加', openingDate: iso(today) }, { name: '負の客室', openingDate: iso(today), rooms: -1 }],
      })
      expect(bad.status).toBe(400)
      expect(bad.body.errors[0].field).toBe('rows.1.rooms')
      expect(await prisma.newHotelOpening.count({ where: { hotelId: HOTEL_A } })).toBe(2)
    })

    it('マネージャーは削除できる', async () => {
      const res = await request(app)
        .delete(`/api/v1/new-hotels/${id}`)
        .query({ hotelId: HOTEL_A })
        .set('Authorization', `Bearer ${tokens.manager}`)
      expect(res.status).toBe(200)
      expect(await prisma.newHotelOpening.count({ where: { id } })).toBe(0)
    })
  })
})
