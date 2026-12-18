import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// 団体（P1-4）と販売チャネルのマスタ（P1-5・A-06）の統合テスト。
// - 団体の登録は MANAGER 以上。予約明細の団体コードで実予約を照合し、wash 率は登録 → 過去の率の順に使う
// - 取得 PC からの団体の取り込みは団体コードで作成・更新
// - チャネル別の分析に、マスタの区分・手数料率からネット ADR を出す
// DATABASE_URL が無ければスキップする。データはプレフィクス gctest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'gctest'
const PASSWORD = 'Test123456'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`
const MANAGER = `${PREFIX}-manager@example.com`
const OPERATOR = `${PREFIX}-operator@example.com`
const ADMIN = `${PREFIX}-admin@example.com`

describeIntegration('団体・販売チャネル', () => {
  let app: Express
  let prisma: PrismaClient
  const tokens: Record<string, string> = {}

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({ where: { OR: [{ tenantId: { startsWith: PREFIX } }, { userId: { in: users.map((u) => u.id) } }] } })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
  }
  const login = async (email: string) =>
    (await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })).body.data.tokens.accessToken as string

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: 'テナント' } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: 'ホテル', totalRooms: 100 } })
    const password = await bcrypt.hash(PASSWORD, 10)
    await prisma.user.createMany({
      data: [
        { email: MANAGER, password, name: 'マネージャー', role: 'MANAGER', tenantId: TENANT },
        { email: OPERATOR, password, name: 'オペレーター', role: 'OPERATOR', tenantId: TENANT },
        { email: ADMIN, password, name: '管理者', role: 'ADMIN', tenantId: TENANT },
      ],
    })
    tokens.manager = await login(MANAGER)
    tokens.operator = await login(OPERATOR)
    tokens.admin = await login(ADMIN)
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('団体を登録し、予約明細の団体コードで実予約を照合する。オペレーターは登録できない', async () => {
    const body = { hotelId: HOTEL, code: 'G100', name: '〇〇高校', groupType: '修学旅行', agent: 'JTB', stayStartDate: '2030-05-10', stayEndDate: '2030-05-12', rooms: 20, certainty: 80 }
    const denied = await request(app).post('/api/v1/settings/groups').set('Authorization', `Bearer ${tokens.operator}`).send(body)
    expect(denied.status).toBe(403)
    const created = await request(app).post('/api/v1/settings/groups').set('Authorization', `Bearer ${tokens.manager}`).send(body)
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    const dup = await request(app).post('/api/v1/settings/groups').set('Authorization', `Bearer ${tokens.manager}`).send(body)
    expect(dup.status).toBe(400)

    await prisma.reservation.createMany({
      data: [
        { tenantId: TENANT, hotelId: HOTEL, reservationCode: 'GR1', bookedDate: new Date('2030-01-01'), checkInDate: new Date('2030-05-10'), nights: 2, rooms: 18, guests: 40, revenue: 720000, segment: 'GROUP', groupType: '修学旅行', groupCode: 'G100' },
      ],
    })
    const list = await request(app).get('/api/v1/settings/groups').query({ hotelId: HOTEL, from: '2030-01-01' }).set('Authorization', `Bearer ${tokens.operator}`)
    expect(list.status).toBe(200)
    expect(list.body.data.groups[0]).toMatchObject({
      code: 'G100',
      nights: 2,
      pickup: { pickedUpRooms: 18, pickedUpRoomNights: 36, cancelledRoomNights: 0, revenue: 720000 },
      remainingBlock: 2,
      effectiveWashRate: 0,
      washRateSource: 'none',
      expectedRooms: 18,
    })

    const id = list.body.data.groups[0].id
    const updated = await request(app).put(`/api/v1/settings/groups/${id}`).set('Authorization', `Bearer ${tokens.manager}`).send({ ...body, washRate: 0.1 })
    expect(updated.status).toBe(200)
    const after = await request(app).get('/api/v1/settings/groups').query({ hotelId: HOTEL, from: '2030-01-01' }).set('Authorization', `Bearer ${tokens.operator}`)
    expect(after.body.data.groups[0]).toMatchObject({ washRateSource: 'registered', expectedRooms: 16 })
  })

  it('出発日は宿泊日に含めず、0泊の団体は拒否する', async () => {
    const body = { hotelId: HOTEL, code: 'GCHECKOUT', name: '出発日確認', stayStartDate: '2030-07-10', stayEndDate: '2030-07-11', rooms: 4 }
    const created = await request(app).post('/api/v1/settings/groups').set('Authorization', `Bearer ${tokens.manager}`).send(body)
    expect(created.status, JSON.stringify(created.body)).toBe(201)

    const checkoutDay = await request(app).get('/api/v1/settings/groups').query({ hotelId: HOTEL, from: '2030-07-11', to: '2030-07-11' }).set('Authorization', `Bearer ${tokens.operator}`)
    expect(checkoutDay.body.data.groups).toHaveLength(0)

    const zeroNight = await request(app).post('/api/v1/settings/groups').set('Authorization', `Bearer ${tokens.manager}`).send({ ...body, code: 'GZERO', stayEndDate: '2030-07-10' })
    expect(zeroNight.status).toBe(400)
  })

  it('取得 PC から団体を団体コードで取り込む', async () => {
    const key = (await request(app).post('/api/v1/settings/integration-keys').set('Authorization', `Bearer ${tokens.admin}`).send({ hotelId: HOTEL, name: '取得PC' })).body.data.key as string
    const send = (rows: unknown[]) => request(app).post('/api/v1/integrations/imports/groups').set('Authorization', `Bearer ${key}`).send({ rows })
    const first = await send([
      { code: 'G100', name: '〇〇高校（更新）', groupType: '修学旅行', stayStartDate: '2030-05-10', stayEndDate: '2030-05-12', rooms: 18 },
      { code: 'G200', name: 'AGT企画', groupType: 'AGT企画団体', stayStartDate: '2030-06-01', stayEndDate: '2030-06-02', rooms: 10, certainty: 50 },
    ])
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.data).toMatchObject({ total: 2, created: 1, updated: 1 })
    const dup = await send([
      { code: 'X', name: 'a', stayStartDate: '2030-05-10', stayEndDate: '2030-05-11', rooms: 1 },
      { code: 'X', name: 'b', stayStartDate: '2030-05-10', stayEndDate: '2030-05-11', rooms: 1 },
    ])
    expect(dup.status).toBe(400)
    expect(await prisma.groupBooking.count({ where: { hotelId: HOTEL, code: { in: ['G100', 'G200'] } } })).toBe(2)
  })

  it('販売チャネルのマスタからチャネル別分析にネット ADR と区分を出す', async () => {
    const add = (code: string, name: string, category: string, commissionRate: number) =>
      request(app).post('/api/v1/settings/sales-channels').set('Authorization', `Bearer ${tokens.manager}`).send({ hotelId: HOTEL, code, name, category, commissionRate })
    expect((await add('RAKUTEN', '楽天トラベル', 'OTA', 0.1)).status).toBe(201)
    expect((await add('RAKUTEN', '楽天', 'OTA', 0.1)).status).toBe(400)
    expect((await add('rakuten', '楽天', 'OTA', 0.1)).status).toBe(400)
    const denied = await request(app).post('/api/v1/settings/sales-channels').set('Authorization', `Bearer ${tokens.operator}`).send({ hotelId: HOTEL, code: 'A', name: 'A' })
    expect(denied.status).toBe(403)

    await prisma.otaChannelData.createMany({
      data: [
        { tenantId: TENANT, hotelId: HOTEL, date: new Date('2030-03-01'), channel: '楽天トラベル', roomsSold: 10, revenue: 200000, adr: 20000 },
        { tenantId: TENANT, hotelId: HOTEL, date: new Date('2030-03-01'), channel: '公式', roomsSold: 5, revenue: 100000, adr: 20000 },
      ],
    })
    const res = await request(app).get('/api/v1/analysis/channels').query({ hotelId: HOTEL, year: 2030, month: 3 }).set('Authorization', `Bearer ${tokens.operator}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.hasChannelMaster).toBe(true)
    // 売上の定義は既定で税込み（ROOM_GROSS）なので、消費税を外してから手数料を引く（A-05）: 200,000 ÷ 1.1 × 0.9
    expect(res.body.data.channels.find((c: { channel: string }) => c.channel === '楽天トラベル')).toMatchObject({ category: 'OTA', netRevenue: 163636, netAdr: 16364 })
    expect(res.body.data.categories.map((c: { category: string }) => c.category).sort()).toEqual(['OTA', '未分類'])

    const list = await request(app).get('/api/v1/settings/sales-channels').query({ hotelId: HOTEL }).set('Authorization', `Bearer ${tokens.operator}`)
    expect(list.body.data).toHaveLength(1)
    const del = await request(app).delete(`/api/v1/settings/sales-channels/${list.body.data[0].id}`).query({ hotelId: HOTEL }).set('Authorization', `Bearer ${tokens.manager}`)
    expect(del.status).toBe(200)
  })

  it('アンダースコアを含む別コードを重複と誤認しない', async () => {
    const add = (code: string) =>
      request(app).post('/api/v1/settings/sales-channels').set('Authorization', `Bearer ${tokens.manager}`).send({ hotelId: HOTEL, code, name: code })
    expect((await add('AGT1A')).status).toBe(201)
    // PostgreSQL の ILIKE では _ が1文字ワイルドカードなので、AGT_A が AGT1A に当たってはいけない
    expect((await add('AGT_A')).status).toBe(201)
    expect((await add('agt1a')).status).toBe(400)

    await prisma.salesChannel.deleteMany({ where: { hotelId: HOTEL, code: { in: ['AGT1A', 'AGT_A'] } } })
  })

  it('大文字小文字だけ違う販売チャネルの同時作成は1件だけ成功する', async () => {
    const add = (code: string) =>
      request(app).post('/api/v1/settings/sales-channels').set('Authorization', `Bearer ${tokens.manager}`).send({ hotelId: HOTEL, code, name: code })
    const results = await Promise.all([add('CASECH'), add('casech')])
    expect(results.map((res) => res.status).sort()).toEqual([201, 400])

    const saved = await prisma.salesChannel.findMany({ where: { hotelId: HOTEL, code: { in: ['CASECH', 'casech'] } } })
    expect(saved).toHaveLength(1)
    await prisma.salesChannel.deleteMany({ where: { hotelId: HOTEL, code: { in: ['CASECH', 'casech'] } } })
  })
})
