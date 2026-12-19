import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// PMS の販売停止の取り込みでも、画面登録と同じく重なる日の合計を客室数に収める。
// 合計だけが超える行を通すと、販売可能室数が実態より少なく（最小0）出て稼働率・RevPAR・在庫表が歪む。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'rcicap'
const PASSWORD = 'Test123456'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`
const ADMIN = `${PREFIX}-admin@example.com`

describeIntegration('PMS販売停止取り込みの室数上限', () => {
  let app: Express
  let prisma: PrismaClient
  let adminToken = ''
  let integrationKey = ''

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: { startsWith: PREFIX } }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.integrationRun.deleteMany({ where: { tenantId: { startsWith: PREFIX } } })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: 'テナント' } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: 'ホテル', totalRooms: 100 } })
    await prisma.roomType.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: 'ツイン', code: 'TWN', capacity: 2, count: 20 } })
    await prisma.user.create({
      data: { email: ADMIN, password: await bcrypt.hash(PASSWORD, 10), name: '管理者', role: 'ADMIN', tenantId: TENANT },
    })
    const login = await request(app).post('/api/v1/auth/login').send({ email: ADMIN, password: PASSWORD })
    expect(login.status, JSON.stringify(login.body)).toBe(200)
    adminToken = login.body.data.tokens.accessToken
    const key = await request(app)
      .post('/api/v1/settings/integration-keys')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ hotelId: HOTEL, name: '取得PC' })
    expect(key.status, JSON.stringify(key.body)).toBe(201)
    integrationKey = key.body.data.key
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  const send = (rows: unknown[], dryRun = false) =>
    request(app)
      .post('/api/v1/integrations/imports/room-closures')
      .set('Authorization', `Bearer ${integrationKey}`)
      .send({ replaceFrom: '2027-04-01', replaceTo: '2027-04-30', rows, dryRun })

  it('重なる行の合計が客室数を超える取り込みは止め、1件も書かない', async () => {
    const preview = await send([
      { externalCode: 'CAP1', startDate: '2027-04-10', endDate: '2027-04-20', rooms: 60 },
      { externalCode: 'CAP2', startDate: '2027-04-15', endDate: '2027-04-16', rooms: 50 },
    ], true)
    expect(preview.status, JSON.stringify(preview.body)).toBe(400)

    const res = await send([
      { externalCode: 'CAP1', startDate: '2027-04-10', endDate: '2027-04-20', rooms: 60 },
      { externalCode: 'CAP2', startDate: '2027-04-15', endDate: '2027-04-16', rooms: 50 },
    ])

    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(await prisma.roomClosure.count({ where: { hotelId: HOTEL, externalCode: { in: ['CAP1', 'CAP2'] } } })).toBe(0)
  })

  it('ホテル全体の停止と重なるタイプ別の合計がタイプの室数を超える取り込みは止める', async () => {
    const res = await send([
      { externalCode: 'CAP3', startDate: '2027-04-10', endDate: '2027-04-20', rooms: 10 },
      { externalCode: 'CAP4', roomTypeCode: 'TWN', startDate: '2027-04-15', endDate: '2027-04-16', rooms: 11 },
    ])

    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(await prisma.roomClosure.count({ where: { hotelId: HOTEL, externalCode: { in: ['CAP3', 'CAP4'] } } })).toBe(0)
  })

  it('ホテル全体の停止だけなら、タイプの室数より大きくても客室数まで取り込める', async () => {
    const res = await send([{ externalCode: 'CAP5', startDate: '2027-04-10', endDate: '2027-04-20', rooms: 30 }])

    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(await prisma.roomClosure.count({ where: { hotelId: HOTEL, externalCode: 'CAP5' } })).toBe(1)
  })
})
