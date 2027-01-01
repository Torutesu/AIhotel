import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { addUtcDays, todayJst } from '../lib/date.js'

// 競合価格（#9）と OTB（#24 E2）の取り込みの統合テスト。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス xitest）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'xitest'
const TENANT = `${PREFIX}-tenant`
const OTHER_TENANT = `${PREFIX}-tenant-b`
const HOTEL = `${PREFIX}-hotel`
const PASSWORD = 'Test1234'

describeIntegration('競合価格と OTB の取り込み（#9 / #24）', () => {
  let app: Express
  let prisma: PrismaClient
  const tokens: Record<string, string> = {}
  const today = todayJst()
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  const post = (path: string, key: string, body: object) =>
    request(app).post(path).set('Authorization', `Bearer ${tokens[key]}`).send(body)

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: { in: [TENANT, OTHER_TENANT] } }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { in: [TENANT, OTHER_TENANT] } } })
  }

  beforeAll(async () => {
    const appModule = await import('../app.js')
    app = appModule.app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()

    const password = await bcrypt.hash(PASSWORD, 10)
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: TENANT } })
    await prisma.tenant.create({ data: { id: OTHER_TENANT, code: OTHER_TENANT, name: OTHER_TENANT } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: HOTEL, totalRooms: 50 } })
    await prisma.competitor.createMany({
      data: [
        { tenantId: TENANT, hotelId: HOTEL, name: '競合A' },
        { tenantId: TENANT, hotelId: HOTEL, name: '削除済み', isActive: false },
      ],
    })
    await prisma.user.createMany({
      data: [
        { email: `${PREFIX}-manager@example.com`, password, name: 'm', role: 'MANAGER', tenantId: TENANT, hotelId: HOTEL },
        { email: `${PREFIX}-operator@example.com`, password, name: 'o', role: 'OPERATOR', tenantId: TENANT, hotelId: HOTEL },
        { email: `${PREFIX}-other@example.com`, password, name: 'x', role: 'ADMIN', tenantId: OTHER_TENANT },
      ],
    })
    for (const key of ['manager', 'operator', 'other']) {
      const res = await request(app).post('/api/v1/auth/login').send({ email: `${PREFIX}-${key}@example.com`, password: PASSWORD })
      tokens[key] = res.body.data.tokens.accessToken
    }
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  describe('競合価格（#9）', () => {
    const day = () => iso(addUtcDays(today, 3))

    it('取得元をまたいで人数ごとの最安値を保存し、取得日時と満室を残す。監査ログに件数が残る', async () => {
      const res = await post('/api/v1/imports/competitor-prices', 'manager', {
        hotelId: HOTEL,
        rows: [
          { competitorName: '競合A', date: day(), price1P: 12000, price2P: 20000, source: 'rakuten', observedAt: new Date().toISOString() },
          { competitorName: '競合A', date: day(), price1P: 11000, source: 'jalan' },
          { competitorName: '競合A', date: iso(addUtcDays(today, 4)), soldOut: true, source: 'rakuten' },
        ],
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data).toMatchObject({ total: 3, aggregated: 2, created: 2, updated: 0 })

      const rows = await prisma.competitorPriceData.findMany({ where: { tenantId: TENANT }, orderBy: { date: 'asc' } })
      expect(rows[0]).toMatchObject({ price1P: 11000, price2P: 20000, soldOut: false, dataSource: 'jalan+rakuten' })
      expect(rows[0].observedAt).not.toBeNull()
      expect(rows[1]).toMatchObject({ price1P: null, soldOut: true })

      const log = await prisma.auditLog.findFirst({ where: { tenantId: TENANT, entity: 'CompetitorPriceData' } })
      expect(log?.newValue).toMatchObject({ import: 'competitor-prices', aggregated: 2 })
    })

    it('同じ観測値を再送しても、観測行と代表値を増やさない（#144）', async () => {
      const date = iso(addUtcDays(today, 30))
      const body = {
        hotelId: HOTEL,
        rows: [{ competitorName: '競合A', date, price1P: 16000, source: 'rakuten', observedAt: '2026-12-01T03:00:00.000Z' }],
      }
      const first = await post('/api/v1/imports/competitor-prices', 'manager', body)
      expect(first.status).toBe(200)
      expect(first.body.data).toMatchObject({ created: 1, updated: 0 })
      const stayDate = new Date(`${date}T00:00:00Z`)
      const beforeRows = await prisma.competitorRateObservation.findMany({ where: { tenantId: TENANT, stayDate } })
      const before = await prisma.competitorPriceData.findFirstOrThrow({ where: { tenantId: TENANT, date: stayDate } })
      expect(beforeRows).toHaveLength(1)

      const preview = await post('/api/v1/imports/competitor-prices', 'manager', { ...body, dryRun: true })
      expect(preview.status).toBe(200)
      expect(preview.body.data).toMatchObject({ created: 0, updated: 0 })

      const second = await post('/api/v1/imports/competitor-prices', 'manager', body)
      expect(second.status).toBe(200)
      expect(second.body.data).toMatchObject({ created: 0, updated: 0 })
      expect(await prisma.competitorRateObservation.count({ where: { tenantId: TENANT, stayDate } })).toBe(1)
      const after = await prisma.competitorPriceData.findFirstOrThrow({ where: { tenantId: TENANT, date: stayDate } })
      expect(after.updatedAt.getTime()).toBe(before.updatedAt.getTime())
      expect(after.observedAt?.toISOString()).toBe('2026-12-01T03:00:00.000Z')
    })

    it('新しい観測が50件あっても、別の取得元の最新はdryRun・保存の両方で代表値に入る（#144）', async () => {
      const date = iso(addUtcDays(today, 31))
      const stayDate = new Date(`${date}T00:00:00Z`)
      const base = new Date('2026-12-02T00:00:00Z')
      const at = (seconds: number) => new Date(base.getTime() + seconds * 1000).toISOString()
      const competitor = await prisma.competitor.findFirstOrThrow({ where: { tenantId: TENANT, name: '競合A' } })
      await prisma.competitorRateObservation.createMany({
        data: Array.from({ length: 49 }, (_, i) => ({
          tenantId: TENANT,
          competitorId: competitor.id,
          stayDate,
          source: 'rakuten',
          price1P: 20000,
          soldOut: false,
          observedAt: new Date(at(50 + i)),
        })),
      })
      const initial = await post('/api/v1/imports/competitor-prices', 'manager', {
        hotelId: HOTEL,
        rows: [{ competitorName: '競合A', date, price1P: 20000, source: 'rakuten', observedAt: at(99) }],
      })
      expect(initial.status).toBe(200)

      const body = {
        hotelId: HOTEL,
        rows: [{ competitorName: '競合A', date, price1P: 10000, source: 'manual', observedAt: at(0) }],
      }
      const preview = await post('/api/v1/imports/competitor-prices', 'manager', { ...body, dryRun: true })
      expect(preview.status).toBe(200)
      expect(preview.body.data).toMatchObject({ created: 0, updated: 1 })
      const actual = await post('/api/v1/imports/competitor-prices', 'manager', body)
      expect(actual.status).toBe(200)
      expect(actual.body.data).toMatchObject({ created: 0, updated: 1 })
      const representative = await prisma.competitorPriceData.findFirstOrThrow({ where: { tenantId: TENANT, date: stayDate } })
      expect(representative).toMatchObject({ price1P: 10000, dataSource: 'manual+rakuten' })
    })

    it('取得元を別々に取り込んでも、観測値から代表値を作り直すので最安値がまとまる（#9 段階B）', async () => {
      const date = iso(addUtcDays(today, 20))
      await post('/api/v1/imports/competitor-prices', 'manager', {
        hotelId: HOTEL,
        rows: [{ competitorName: '競合A', date, price1P: 15000, source: 'rakuten' }],
      })
      await post('/api/v1/imports/competitor-prices', 'manager', {
        hotelId: HOTEL,
        rows: [{ competitorName: '競合A', date, price1P: 14000, source: 'official' }],
      })
      const row = await prisma.competitorPriceData.findFirstOrThrow({ where: { tenantId: TENANT, date: new Date(`${date}T00:00:00Z`) } })
      expect(row).toMatchObject({ price1P: 14000, dataSource: 'official+rakuten' })
      expect(await prisma.competitorRateObservation.count({ where: { tenantId: TENANT, stayDate: new Date(`${date}T00:00:00Z`) } })).toBe(2)
    })

    it('未登録・論理削除済みの競合名は 400 で、1行も書き込まない', async () => {
      const before = await prisma.competitorPriceData.count({ where: { tenantId: TENANT } })
      const res = await post('/api/v1/imports/competitor-prices', 'manager', {
        hotelId: HOTEL,
        rows: [
          { competitorName: '競合A', date: iso(addUtcDays(today, 10)), price1P: 10000 },
          { competitorName: '削除済み', date: iso(addUtcDays(today, 10)), price1P: 10000 },
        ],
      })
      expect(res.status).toBe(400)
      expect(res.body.errors[0].field).toBe('rows.1.competitorName')
      expect(await prisma.competitorPriceData.count({ where: { tenantId: TENANT } })).toBe(before)
    })

    it('同じ名前の競合が複数あるときは 400 で、1行も書き込まない', async () => {
      const date = iso(addUtcDays(today, 80))
      const stayDate = new Date(`${date}T00:00:00Z`)
      const duplicate = await prisma.competitor.create({
        data: { tenantId: TENANT, hotelId: HOTEL, name: '競合A' },
      })
      const beforeObservations = await prisma.competitorRateObservation.count({ where: { tenantId: TENANT, stayDate } })
      const beforeRepresentatives = await prisma.competitorPriceData.count({ where: { tenantId: TENANT, date: stayDate } })
      try {
        const res = await post('/api/v1/imports/competitor-prices', 'manager', {
          hotelId: HOTEL,
          rows: [{ competitorName: '競合A', date, price1P: 10000 }],
        })
        expect(res.status).toBe(400)
        expect(res.body.errors[0].field).toBe('rows.0.competitorName')
        expect(await prisma.competitorRateObservation.count({ where: { tenantId: TENANT, stayDate } })).toBe(beforeObservations)
        expect(await prisma.competitorPriceData.count({ where: { tenantId: TENANT, date: stayDate } })).toBe(beforeRepresentatives)
      } finally {
        await prisma.competitorRateObservation.deleteMany({ where: { tenantId: TENANT, stayDate } })
        await prisma.competitorPriceData.deleteMany({ where: { tenantId: TENANT, date: stayDate } })
        await prisma.competitor.deleteMany({ where: { id: duplicate.id } })
      }
    })

    it('オペレーターは 403、他テナントは 403', async () => {
      const body = { hotelId: HOTEL, rows: [{ competitorName: '競合A', date: day(), price1P: 1 }] }
      expect((await post('/api/v1/imports/competitor-prices', 'operator', body)).status).toBe(403)
      expect((await post('/api/v1/imports/competitor-prices', 'other', body)).status).toBe(403)
    })
  })

  it('朝食付きは参考欄だけに保存し、再送・混在・プレビューでも代表値を汚さない', async () => {
    const path = '/api/v1/imports/competitor-prices'
    const stay = addUtcDays(today, 35)
    const row = { competitorName: '競合A', date: iso(stay), source: 'official-breakfast', price2P: 5000, observedAt: new Date().toISOString() }
    const body = { hotelId: HOTEL, rows: [row] }
    const where = { tenantId: TENANT, stayDate: stay }
    for (const change of [{ observedAt: undefined }, { soldOut: true }, { price1P: 1 }, { price3P: 1 }, { price2P: null }]) {
      const res = await post(path, 'manager', { ...body, rows: [row, { ...row, ...change, source: 'jalan-breakfast' }] })
      expect(res.status).toBe(400)
    }
    const preview = await post(path, 'manager', { ...body, dryRun: true })
    expect(preview.body.data).toMatchObject({ breakfastReferenceRows: 1, aggregated: 0, created: 0 })
    expect(await prisma.competitorRateObservation.count({ where })).toBe(0)
    const first = await post(path, 'manager', body)
    expect(first.body.data).toMatchObject({ breakfastReferenceRows: 1, aggregated: 0, priceMoveAlerts: 0 })
    expect(await prisma.competitorPriceData.count({ where: { tenantId: TENANT, date: stay } })).toBe(0)
    const mixed = await post(path, 'manager', { ...body, rows: [row, { ...row, source: 'official', price2P: 30000 }] })
    expect(mixed.body.data).toMatchObject({ breakfastReferenceRows: 1, aggregated: 1, created: 1 })
    const before = await prisma.competitorPriceData.findFirstOrThrow({ where: { tenantId: TENANT, date: stay } })
    expect((await post(path, 'manager', body)).body.data).toMatchObject({ updated: 0, priceMoveAlerts: 0 })
    expect(await prisma.competitorRateObservation.count({ where })).toBe(2)
    expect(await prisma.competitorPriceData.findUnique({ where: { id: before.id } })).toEqual(before)
    const { getCompetitorAnalysisService } = await import('../services/analysisService.js')
    const result = await getCompetitorAnalysisService(HOTEL, stay, stay)
    const hotel = result.competitors.find(c => c.name === row.competitorName)
    expect(hotel?.breakfastReference).toMatchObject([{ price: 5000, source: row.source, date: row.date }])
    expect(hotel?.byOccupancy[2].minPrice).toBe(30000)
  })

  describe('OTB（#24 E2）', () => {
    it('取込日からの残日数で保存し、同じ日の再取り込みは上書きする', async () => {
      const capturedDate = iso(today)
      const rows = [
        { stayDate: iso(today), roomsBooked: 40 },
        { stayDate: iso(addUtcDays(today, 30)), roomsBooked: 12 },
      ]
      const first = await post('/api/v1/imports/otb', 'manager', { hotelId: HOTEL, capturedDate, rows })
      expect(first.status, JSON.stringify(first.body)).toBe(200)
      expect(first.body.data).toMatchObject({ total: 2, created: 2, updated: 0, capturedDate })

      const again = await post('/api/v1/imports/otb', 'manager', {
        hotelId: HOTEL,
        rows: [{ stayDate: iso(addUtcDays(today, 30)), roomsBooked: 15 }],
      })
      expect(again.body.data).toMatchObject({ created: 0, updated: 1 })

      const saved = await prisma.bookingCurveData.findMany({ where: { hotelId: HOTEL }, orderBy: { daysBefore: 'asc' } })
      expect(saved.map((r) => [r.daysBefore, r.roomsBooked])).toEqual([
        [0, 40],
        [30, 15],
      ])
    })

    it('dryRun は書き込まない。過去の宿泊日と客室数超えは 400', async () => {
      const dry = await post('/api/v1/imports/otb', 'manager', {
        hotelId: HOTEL,
        dryRun: true,
        rows: [{ stayDate: iso(addUtcDays(today, 60)), roomsBooked: 5 }],
      })
      expect(dry.body.data).toMatchObject({ dryRun: true, created: 1 })
      expect(await prisma.bookingCurveData.count({ where: { hotelId: HOTEL, daysBefore: 60 } })).toBe(0)

      const bad = await post('/api/v1/imports/otb', 'manager', {
        hotelId: HOTEL,
        rows: [
          { stayDate: iso(addUtcDays(today, -1)), roomsBooked: 5 },
          { stayDate: iso(addUtcDays(today, 5)), roomsBooked: 51 },
        ],
      })
      expect(bad.status).toBe(400)
      expect(bad.body.errors.map((e: { field: string }) => e.field)).toEqual(['rows.0.stayDate', 'rows.1.roomsBooked'])
    })

    it('データ無し（null）の行は書かず、過去の取得日の受信日時はその日にする（P2-3・P2-5）', async () => {
      const past = addUtcDays(today, -3)
      const res = await post('/api/v1/imports/otb', 'manager', {
        hotelId: HOTEL,
        capturedDate: iso(past),
        rows: [
          { stayDate: iso(addUtcDays(today, 70)), roomsBooked: 7 },
          { stayDate: iso(addUtcDays(today, 71)), roomsBooked: null },
        ],
      })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data).toMatchObject({ total: 1, skippedNoData: 1 })
      const saved = await prisma.bookingCurveData.findMany({ where: { hotelId: HOTEL, stayDate: { in: [addUtcDays(today, 70), addUtcDays(today, 71)] } } })
      expect(saved).toHaveLength(1)
      expect(saved[0].capturedAt.toISOString()).toBe(past.toISOString())
    })

    it('上限の1000行もまとめて取り込める（取得PCの最大payloadと同じ量）', async () => {
      const rows = Array.from({ length: 1000 }, (_, i) => ({
        stayDate: iso(addUtcDays(today, i + 100)),
        roomsBooked: i % 50,
      }))
      const res = await post('/api/v1/imports/otb', 'manager', { hotelId: HOTEL, rows })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data).toMatchObject({ total: 1000, created: 1000, updated: 0 })

      const savedCount = await prisma.bookingCurveData.count({
        where: { hotelId: HOTEL, stayDate: { gte: addUtcDays(today, 100), lte: addUtcDays(today, 1099) } },
      })
      expect(savedCount).toBe(1000)
      const first = await prisma.bookingCurveData.findFirstOrThrow({ where: { hotelId: HOTEL, stayDate: addUtcDays(today, 100) } })
      expect(first).toMatchObject({ daysBefore: 100, roomsBooked: 0 })
    })
  })
})
