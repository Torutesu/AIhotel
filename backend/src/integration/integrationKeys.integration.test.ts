import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { createHash } from 'node:crypto'

// 連携キーの受け口（#141 — 最小版）の統合テスト。
// - 発行・一覧・失効は ADMIN（と運営）だけ。鍵そのものは発行時の1回しか返らず、DB にはハッシュだけ
// - 鍵は1つのホテルにだけ効く。本文に別のホテルを書いても取り込めない
// - 失効・期限切れ・テナントの停止・IP 制限は、人のログインと同じに効く
// - 鍵では人の API（/api/v1/imports など）は使えない
//
// DATABASE_URL が無ければスキップする。データはプレフィクス iktest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'iktest'
const PASSWORD = 'Test123456'
const TENANT_A = `${PREFIX}-tenant-a`
const TENANT_B = `${PREFIX}-tenant-b`
const HOTEL_A = `${PREFIX}-hotel-a`
const HOTEL_A2 = `${PREFIX}-hotel-a2`
const HOTEL_B = `${PREFIX}-hotel-b`
const ADMIN_A = `${PREFIX}-admin-a@example.com`
const MANAGER_A = `${PREFIX}-manager-a@example.com`
const ADMIN_B = `${PREFIX}-admin-b@example.com`

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex')

describeIntegration('連携キーの受け口（#141）', () => {
  let app: Express
  let prisma: PrismaClient
  const tokens: Record<string, string> = {}

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: { startsWith: PREFIX } }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    // ホテル・連携キー・取り込んだデータは tenant の onDelete: Cascade で消える
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
  }

  async function login(email: string) {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return res.body.data.tokens.accessToken as string
  }

  /** ADMIN_A で HOTEL_A（または指定のホテル）の鍵を発行して、鍵そのものと ID を返す */
  async function issueKey(hotelId = HOTEL_A, token = tokens.adminA, extra: Record<string, unknown> = {}) {
    const res = await request(app)
      .post('/api/v1/settings/integration-keys')
      .set('Authorization', `Bearer ${token}`)
      .send({ hotelId, name: '取得PC', ...extra })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    return { key: res.body.data.key as string, id: res.body.data.id as string }
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()

    await prisma.tenant.createMany({
      data: [
        { id: TENANT_A, code: TENANT_A, name: 'テナントA' },
        { id: TENANT_B, code: TENANT_B, name: 'テナントB' },
      ],
    })
    await prisma.hotel.createMany({
      data: [
        { id: HOTEL_A, tenantId: TENANT_A, name: '自ホテル', totalRooms: 50 },
        { id: HOTEL_A2, tenantId: TENANT_A, name: '同じテナントの別ホテル', totalRooms: 50 },
        { id: HOTEL_B, tenantId: TENANT_B, name: '他テナントのホテル', totalRooms: 50 },
      ],
    })
    const password = await bcrypt.hash(PASSWORD, 10)
    await prisma.user.createMany({
      data: [
        { email: ADMIN_A, password, name: '管理者A', role: 'ADMIN', tenantId: TENANT_A },
        { email: MANAGER_A, password, name: 'マネージャーA', role: 'MANAGER', tenantId: TENANT_A },
        { email: ADMIN_B, password, name: '管理者B', role: 'ADMIN', tenantId: TENANT_B },
      ],
    })
    tokens.adminA = await login(ADMIN_A)
    tokens.managerA = await login(MANAGER_A)
    tokens.adminB = await login(ADMIN_B)
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  describe('発行・一覧・失効', () => {
    it('ADMIN が発行すると鍵は1回だけ返り、DB と一覧にはハッシュと先頭部分しか残らない', async () => {
      const { key, id } = await issueKey()
      expect(key).toMatch(/^rsk_[A-Za-z0-9_-]{43}$/)

      const stored = await prisma.integrationKey.findUniqueOrThrow({ where: { id } })
      expect(stored.keyHash).toBe(sha256(key))
      expect(stored.tenantId).toBe(TENANT_A)
      expect(stored.hotelId).toBe(HOTEL_A)
      expect(key.startsWith(stored.keyPrefix)).toBe(true)
      expect(stored.keyPrefix.length).toBeLessThan(16)

      const list = await request(app)
        .get('/api/v1/settings/integration-keys')
        .query({ hotelId: HOTEL_A })
        .set('Authorization', `Bearer ${tokens.adminA}`)
      expect(list.status).toBe(200)
      const listed = list.body.data.find((k: { id: string }) => k.id === id)
      expect(listed.keyPrefix).toBe(stored.keyPrefix)
      expect(JSON.stringify(list.body)).not.toContain(key)
      expect(JSON.stringify(list.body)).not.toContain(stored.keyHash)

      // 監査ログにも鍵そのものは残らない
      const audit = await prisma.auditLog.findFirstOrThrow({ where: { entity: 'IntegrationKey', entityId: id, action: 'CREATE' } })
      expect(JSON.stringify(audit.newValue)).not.toContain(key)
    })

    it('MANAGER は発行も一覧もできない', async () => {
      const issue = await request(app)
        .post('/api/v1/settings/integration-keys')
        .set('Authorization', `Bearer ${tokens.managerA}`)
        .send({ hotelId: HOTEL_A, name: '取得PC' })
      expect(issue.status).toBe(403)
      const list = await request(app)
        .get('/api/v1/settings/integration-keys')
        .query({ hotelId: HOTEL_A })
        .set('Authorization', `Bearer ${tokens.managerA}`)
      expect(list.status).toBe(403)
    })

    it('他テナントのホテルの鍵は発行できない', async () => {
      const res = await request(app)
        .post('/api/v1/settings/integration-keys')
        .set('Authorization', `Bearer ${tokens.adminA}`)
        .send({ hotelId: HOTEL_B, name: '取得PC' })
      expect(res.status).toBe(403)
      expect(await prisma.integrationKey.count({ where: { hotelId: HOTEL_B } })).toBe(0)
    })

    it('他テナントの鍵の ID を自ホテルの hotelId で失効させようとしても 404 で、鍵は効いたまま', async () => {
      const other = await issueKey(HOTEL_B, tokens.adminB)
      const res = await request(app)
        .delete(`/api/v1/settings/integration-keys/${other.id}`)
        .query({ hotelId: HOTEL_A })
        .set('Authorization', `Bearer ${tokens.adminA}`)
      expect(res.status).toBe(404)
      const status = await request(app).get('/api/v1/integrations/status').set('Authorization', `Bearer ${other.key}`)
      expect(status.status).toBe(200)
    })

    it('失効させた鍵は、次のリクエストから使えない', async () => {
      const { key, id } = await issueKey()
      const before = await request(app).get('/api/v1/integrations/status').set('Authorization', `Bearer ${key}`)
      expect(before.status).toBe(200)

      const revoke = await request(app)
        .delete(`/api/v1/settings/integration-keys/${id}`)
        .query({ hotelId: HOTEL_A })
        .set('Authorization', `Bearer ${tokens.adminA}`)
      expect(revoke.status, JSON.stringify(revoke.body)).toBe(200)
      expect(revoke.body.data.revokedAt).not.toBeNull()

      const after = await request(app).get('/api/v1/integrations/status').set('Authorization', `Bearer ${key}`)
      expect(after.status).toBe(401)
    })

    it('同時の失効では、最初に入った失効日時を残す', async () => {
      const { id } = await issueKey()
      const firstRevokedAt = new Date('2026-12-08T01:00:00Z')

      // 別の操作が失効を書き終えていない行に対して失効を待たせ、
      // コミット後に古い読み込み結果で上書きしないことを確かめる
      let waitForRevoke: Promise<{ status: number; revokedAt: string | null }> | undefined
      await prisma.$transaction(async (tx) => {
        await tx.integrationKey.update({ where: { id }, data: { revokedAt: firstRevokedAt } })
        waitForRevoke = request(app)
          .delete(`/api/v1/settings/integration-keys/${id}`)
          .query({ hotelId: HOTEL_A })
          .set('Authorization', `Bearer ${tokens.adminA}`)
          .then((res) => ({ status: res.status, revokedAt: res.body.data?.revokedAt ?? null }))
        await new Promise((resolve) => setTimeout(resolve, 300))
      })

      const revoked = await waitForRevoke
      expect(revoked?.status).toBe(200)
      expect(revoked?.revokedAt).toBe(firstRevokedAt.toISOString())
      const stored = await prisma.integrationKey.findUniqueOrThrow({ where: { id } })
      expect(stored.revokedAt?.toISOString()).toBe(firstRevokedAt.toISOString())
    })
  })

  describe('受け口の認証', () => {
    it('鍵があれば、鍵のホテルが返る。最後に使った日時が残る', async () => {
      const { key, id } = await issueKey()
      const res = await request(app).get('/api/v1/integrations/status').set('Authorization', `Bearer ${key}`)
      expect(res.status).toBe(200)
      expect(res.body.data).toMatchObject({ hotelId: HOTEL_A, hotelName: '自ホテル' })
      const stored = await prisma.integrationKey.findUniqueOrThrow({ where: { id } })
      expect(stored.lastUsedAt).not.toBeNull()
    })

    it('鍵が無い・形が違う・存在しない鍵・人のアクセストークンは 401', async () => {
      const fake = `rsk_${'A'.repeat(43)}`
      for (const header of [undefined, 'Basic abc', `Bearer ${fake}`, `Bearer ${tokens.adminA}`]) {
        const req = request(app).get('/api/v1/integrations/status')
        const res = header ? await req.set('Authorization', header) : await req
        expect(res.status, String(header)).toBe(401)
        expect(res.body.success).toBe(false)
      }
    })

    it('鍵では人の API は使えない', async () => {
      const { key } = await issueKey()
      const res = await request(app)
        .post('/api/v1/imports/daily-data')
        .set('Authorization', `Bearer ${key}`)
        .send({ hotelId: HOTEL_A, rows: [{ date: '2026-11-01', soldRooms: 1, totalRevenue: 1000 }] })
      expect(res.status).toBe(401)
      const hotels = await request(app).get('/api/v1/hotels').set('Authorization', `Bearer ${key}`)
      expect(hotels.status).toBe(401)
    })

    it('有効期限を過ぎた鍵は 401', async () => {
      const { key, id } = await issueKey(HOTEL_A, tokens.adminA, { expiresInDays: 30 })
      await prisma.integrationKey.update({ where: { id }, data: { expiresAt: new Date(Date.now() - 1000) } })
      const res = await request(app).get('/api/v1/integrations/status').set('Authorization', `Bearer ${key}`)
      expect(res.status).toBe(401)
    })

    it('テナントを停止すると 401、IP 制限の外からは 403', async () => {
      const { key } = await issueKey()
      try {
        await prisma.tenant.update({ where: { id: TENANT_A }, data: { isActive: false } })
        const suspended = await request(app).get('/api/v1/integrations/status').set('Authorization', `Bearer ${key}`)
        expect(suspended.status).toBe(401)
        await prisma.tenant.update({ where: { id: TENANT_A }, data: { isActive: true } })

        await prisma.tenant.update({
          where: { id: TENANT_A },
          data: { ipRestrictionEnabled: true, ipAllowlist: [{ cidr: '203.0.113.0/24', label: 'ホテル' }] },
        })
        const blocked = await request(app).get('/api/v1/integrations/status').set('Authorization', `Bearer ${key}`)
        expect(blocked.status).toBe(403)
      } finally {
        await prisma.tenant.update({
          where: { id: TENANT_A },
          data: { isActive: true, ipRestrictionEnabled: false, ipAllowlist: [] },
        })
      }
    })
  })

  describe('取り込み', () => {
    it('日次実績: hotelId を省くと鍵のホテルに入り、監査ログには鍵が残る（ユーザーは無し）', async () => {
      const { key, id } = await issueKey()
      const res = await request(app)
        .post('/api/v1/integrations/imports/daily-data')
        .set('Authorization', `Bearer ${key}`)
        .send({ rows: [{ date: '2026-11-01', soldRooms: 30, totalRevenue: 600000, guests: 60 }] })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const row = await prisma.dailyData.findFirstOrThrow({ where: { hotelId: HOTEL_A, date: new Date('2026-11-01T00:00:00Z') } })
      expect(row.soldRooms).toBe(30)

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { tenantId: TENANT_A, entity: 'DailyData', entityId: HOTEL_A },
        orderBy: { createdAt: 'desc' },
      })
      expect(audit.userId).toBeNull()
      expect(audit.newValue).toMatchObject({ import: 'daily-data', via: 'integration-key', integrationKeyId: id })
    })

    it('本文に別のホテル（同じテナント・他テナント）を書くと 403 で、何も入らない', async () => {
      const { key } = await issueKey()
      for (const hotelId of [HOTEL_A2, HOTEL_B]) {
        const res = await request(app)
          .post('/api/v1/integrations/imports/daily-data')
          .set('Authorization', `Bearer ${key}`)
          .send({ hotelId, rows: [{ date: '2026-11-02', soldRooms: 10, totalRevenue: 100000 }] })
        expect(res.status, hotelId).toBe(403)
        expect(await prisma.dailyData.count({ where: { hotelId } })).toBe(0)
      }
    })

    it('OTB と予約明細も取り込める', async () => {
      const { key } = await issueKey()
      const otb = await request(app)
        .post('/api/v1/integrations/imports/otb')
        .set('Authorization', `Bearer ${key}`)
        .send({ capturedDate: '2026-11-01', rows: [{ stayDate: '2026-12-20', roomsBooked: 12 }] })
      expect(otb.status, JSON.stringify(otb.body)).toBe(200)

      const reservations = await request(app)
        .post('/api/v1/integrations/imports/reservations')
        .set('Authorization', `Bearer ${key}`)
        .send({
          stayFrom: '2026-11-01',
          stayTo: '2026-11-30',
          rows: [{ bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 2, rooms: 1, reservationCode: 'R1' }],
        })
      expect(reservations.status, JSON.stringify(reservations.body)).toBe(200)
      expect(await prisma.reservation.count({ where: { hotelId: HOTEL_A } })).toBe(1)
    })

    it('競合価格と過去の予約積上も取り込め、受信の記録に種類つきで残る（はいむるぶし導入計画 §3）', async () => {
      const { key, id } = await issueKey()
      await prisma.competitor.create({ data: { tenantId: TENANT_A, hotelId: HOTEL_A, name: '競合X' } })

      const prices = await request(app)
        .post('/api/v1/integrations/imports/competitor-prices')
        .set('Authorization', `Bearer ${key}`)
        .send({ rows: [{ competitorName: '競合X', date: '2026-12-20', price1P: 12000, price2P: 18000, price3P: null }] })
      expect(prices.status, JSON.stringify(prices.body)).toBe(200)
      const competitor = await prisma.competitor.findFirstOrThrow({ where: { hotelId: HOTEL_A, name: '競合X' } })
      expect(await prisma.competitorPriceData.count({ where: { competitorId: competitor.id } })).toBe(1)

      const reference = await request(app)
        .post('/api/v1/integrations/imports/competitor-prices')
        .set('Authorization', `Bearer ${key}`)
        .send({ rows: [{ competitorName: '競合X', date: '2026-12-20', price2P: 9000, source: 'official-breakfast', observedAt: new Date().toISOString() }] })
      expect(reference.status).toBe(200)
      expect(reference.body.data).toMatchObject({ breakfastReferenceRows: 1, aggregated: 0, updated: 0 })
      expect(await prisma.competitorRateObservation.count({ where: { tenantId: TENANT_A, competitorId: competitor.id, source: 'official-breakfast' } })).toBe(1)
      expect(await prisma.competitorPriceData.findFirstOrThrow({ where: { competitorId: competitor.id } })).toMatchObject({ price2P: 18000 })

      const curve = await request(app)
        .post('/api/v1/integrations/imports/booking-curve')
        .set('Authorization', `Bearer ${key}`)
        .send({ rows: [{ stayDate: '2026-10-10', daysBefore: 30, roomsBooked: 12 }, { stayDate: '2026-10-10', daysBefore: 0, roomsBooked: 40 }] })
      expect(curve.status, JSON.stringify(curve.body)).toBe(200)
      expect(await prisma.bookingCurveData.count({ where: { hotelId: HOTEL_A, stayDate: new Date('2026-10-10T00:00:00Z') } })).toBe(2)

      const runs = await prisma.integrationRun.findMany({
        where: { hotelId: HOTEL_A, integrationKeyId: id },
        select: { kind: true, status: true, rowCount: true },
      })
      expect(runs).toEqual(
        expect.arrayContaining([
          { kind: 'competitor-prices', status: 'SUCCEEDED', rowCount: 1 },
          { kind: 'booking-curve', status: 'SUCCEEDED', rowCount: 2 },
        ])
      )
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { tenantId: TENANT_A, entity: 'BookingCurveData', entityId: HOTEL_A },
        orderBy: { createdAt: 'desc' },
      })
      expect(audit.newValue).toMatchObject({ import: 'booking-curve', via: 'integration-key', integrationKeyId: id })
    })

    it('入力が不正なら、人の取り込みと同じ 400', async () => {
      const { key } = await issueKey()
      const res = await request(app)
        .post('/api/v1/integrations/imports/daily-data')
        .set('Authorization', `Bearer ${key}`)
        .send({ rows: [] })
      expect(res.status).toBe(400)
      expect(res.body.success).toBe(false)
    })
  })
})
