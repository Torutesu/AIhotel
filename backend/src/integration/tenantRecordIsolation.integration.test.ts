import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// テナント分離の多層防御のうち、ルートの hotelId 検査をすり抜ける組み合わせの統合テスト（R-3-12、#133）。
//
// 1. 自ホテルの hotelId ＋ 他テナント（・同じテナントの別ホテル）のレコード ID
//    requireHotelAccess は hotelId しか見ないので、自ホテルの hotelId を付ければ必ず通る。
//    レコードを守っているのはサービス層の `where: { id, hotelId }` だけなので、それを固定する。
//    結果は 404（存在を漏らさない）で、相手のレコードは変わらないこと。
// 2. 契約停止・期限切れトライアルのテナントを、バッチが対象から外すこと
//    日次バッチ・外部要因・競合価格の巡回は、どれも listActiveHotelsForJobService で対象を決めている。
//
// DATABASE_URL が無ければスキップする。データはプレフィクス xttest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'xttest'
const PASSWORD = 'Test123456'
const TENANT_A = `${PREFIX}-tenant-a`
const TENANT_B = `${PREFIX}-tenant-b`
const HOTEL_A = `${PREFIX}-hotel-a`
const HOTEL_A2 = `${PREFIX}-hotel-a2`
const HOTEL_B = `${PREFIX}-hotel-b`
const ADMIN_A = `${PREFIX}-admin-a@example.com`

const day = (iso: string) => new Date(`${iso}T00:00:00Z`)

/** 1ホテル分のレコード（ルートで :id に渡せるもの）を作り、ID を返す */
async function seedRecords(prisma: PrismaClient, tenantId: string, hotelId: string) {
  const base = { tenantId, hotelId }
  const [event, newHotel, lock, bound, competitor, priceRank, roomType, alert] = await Promise.all([
    prisma.event.create({
      data: { ...base, name: '守られるイベント', type: 'festival', startDate: day('2030-01-10'), endDate: day('2030-01-11') },
    }),
    prisma.newHotelOpening.create({ data: { ...base, name: '守られる新規ホテル', openingDate: day('2030-02-01') } }),
    prisma.pricingLockPeriod.create({ data: { ...base, startDate: day('2030-03-01'), endDate: day('2030-03-02') } }),
    prisma.priceBoundPeriod.create({ data: { ...base, startDate: day('2030-04-01'), endDate: day('2030-04-02'), minRank: 1 } }),
    prisma.competitor.create({ data: { ...base, name: '守られる競合' } }),
    prisma.priceRank.create({ data: { ...base, rank: 1, label: 'R01', price1P: 10000, price2P: 15000 } }),
    prisma.roomType.create({ data: { ...base, name: '守られるタイプ', code: 'GUARD', capacity: 2, count: 10 } }),
    prisma.alert.create({ data: { ...base, severity: 'YELLOW', title: '守られるアラート', message: '変わらないこと' } }),
  ])
  return {
    event: event.id,
    newHotel: newHotel.id,
    lock: lock.id,
    bound: bound.id,
    competitor: competitor.id,
    priceRank: priceRank.id,
    roomType: roomType.id,
    alert: alert.id,
  }
}

type RecordIds = Awaited<ReturnType<typeof seedRecords>>

/** 相手のレコードの今の状態。操作の前後で比べ、何も変わっていないことを確かめる */
async function snapshot(prisma: PrismaClient, ids: RecordIds) {
  return Promise.all([
    prisma.event.findUnique({ where: { id: ids.event } }),
    prisma.newHotelOpening.findUnique({ where: { id: ids.newHotel } }),
    prisma.pricingLockPeriod.findUnique({ where: { id: ids.lock } }),
    prisma.priceBoundPeriod.findUnique({ where: { id: ids.bound } }),
    prisma.competitor.findUnique({ where: { id: ids.competitor } }),
    prisma.priceRank.findUnique({ where: { id: ids.priceRank } }),
    prisma.roomType.findUnique({ where: { id: ids.roomType } }),
    prisma.alert.findUnique({ where: { id: ids.alert } }),
  ])
}

/** :id を受ける変更系ルートの一覧。hotelId はクエリ（アラートだけボディ）で渡す */
function cases(ids: RecordIds) {
  return [
    { name: 'PUT /events/:id', method: 'put', path: `/api/v1/events/${ids.event}`, body: { name: '書き換え' } },
    { name: 'DELETE /events/:id', method: 'delete', path: `/api/v1/events/${ids.event}` },
    {
      name: 'PUT /new-hotels/:id',
      method: 'put',
      path: `/api/v1/new-hotels/${ids.newHotel}`,
      body: { name: '書き換え' },
    },
    { name: 'DELETE /new-hotels/:id', method: 'delete', path: `/api/v1/new-hotels/${ids.newHotel}` },
    { name: 'DELETE /pricing/locks/:id', method: 'delete', path: `/api/v1/pricing/locks/${ids.lock}` },
    { name: 'DELETE /pricing/bounds/:id', method: 'delete', path: `/api/v1/pricing/bounds/${ids.bound}` },
    {
      name: 'PUT /settings/competitors/:id',
      method: 'put',
      path: `/api/v1/settings/competitors/${ids.competitor}`,
      body: { name: '書き換え' },
    },
    { name: 'DELETE /settings/competitors/:id', method: 'delete', path: `/api/v1/settings/competitors/${ids.competitor}` },
    {
      name: 'PUT /settings/price-ranks/:id',
      method: 'put',
      path: `/api/v1/settings/price-ranks/${ids.priceRank}`,
      body: { price1P: 1 },
    },
    { name: 'DELETE /settings/price-ranks/:id', method: 'delete', path: `/api/v1/settings/price-ranks/${ids.priceRank}` },
    {
      name: 'PUT /settings/room-types/:id',
      method: 'put',
      path: `/api/v1/settings/room-types/${ids.roomType}`,
      body: { count: 1 },
    },
    { name: 'DELETE /settings/room-types/:id', method: 'delete', path: `/api/v1/settings/room-types/${ids.roomType}` },
    {
      name: 'PATCH /dashboard/alerts/:id',
      method: 'patch',
      path: `/api/v1/dashboard/alerts/${ids.alert}`,
      bodyHotel: true,
      body: { status: 'RESOLVED' },
    },
  ] as const
}

describeIntegration('自ホテルの hotelId と他のレコード ID の組み合わせ・停止テナントのバッチ（R-3-12）', () => {
  let app: Express
  let prisma: PrismaClient
  let token = ''
  let other: RecordIds
  let sibling: RecordIds
  let own: RecordIds

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: { startsWith: PREFIX } }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    // ホテルと各レコードは tenant の onDelete: Cascade で消える
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
  }

  /** 自ホテル（HOTEL_A）の hotelId を付けて、指定したレコードを操作する */
  function send(c: ReturnType<typeof cases>[number]) {
    const req = request(app)[c.method](c.path).set('Authorization', `Bearer ${token}`)
    if ('bodyHotel' in c) return req.send({ ...c.body, hotelId: HOTEL_A })
    req.query({ hotelId: HOTEL_A })
    return 'body' in c ? req.send(c.body) : req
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
    // テナント管理者（ADMIN）はテナント内の全ホテルに入れる。いちばん権限の広い顧客側のロールで確かめる
    await prisma.user.create({
      data: { email: ADMIN_A, password: await bcrypt.hash(PASSWORD, 10), name: '管理者A', role: 'ADMIN', tenantId: TENANT_A },
    })
    const login = await request(app).post('/api/v1/auth/login').send({ email: ADMIN_A, password: PASSWORD })
    expect(login.status, JSON.stringify(login.body)).toBe(200)
    token = login.body.data.tokens.accessToken

    ;[own, sibling, other] = await Promise.all([
      seedRecords(prisma, TENANT_A, HOTEL_A),
      seedRecords(prisma, TENANT_A, HOTEL_A2),
      seedRecords(prisma, TENANT_B, HOTEL_B),
    ])
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  describe('自ホテルの hotelId ＋ 他テナントのレコード ID は 404 で、相手のレコードは変わらない', () => {
    it.each(cases({} as RecordIds).map((c) => c.name))('%s', async (name) => {
      const c = cases(other).find((x) => x.name === name)!
      const before = await snapshot(prisma, other)
      const auditsBefore = await prisma.auditLog.count({ where: { tenantId: TENANT_B } })
      const res = await send(c)
      expect(res.status, JSON.stringify(res.body)).toBe(404)
      expect(res.body.success).toBe(false)
      expect(await snapshot(prisma, other)).toEqual(before)
      // 相手のテナントの監査ログに「変更した」記録が残らない
      expect(await prisma.auditLog.count({ where: { tenantId: TENANT_B } })).toBe(auditsBefore)
    })
  })

  describe('同じテナントでも、hotelId と違うホテルのレコード ID は 404', () => {
    it.each(cases({} as RecordIds).map((c) => c.name))('%s', async (name) => {
      const c = cases(sibling).find((x) => x.name === name)!
      const before = await snapshot(prisma, sibling)
      const res = await send(c)
      expect(res.status, JSON.stringify(res.body)).toBe(404)
      expect(await snapshot(prisma, sibling)).toEqual(before)
    })
  })

  // 上の 404 が「ルートが壊れていて常に 404」でないことを、自ホテルのレコードで確かめる
  it('自ホテルの hotelId ＋ 自ホテルのレコード ID なら操作できる', async () => {
    for (const c of cases(own)) {
      const res = await send(c)
      expect(res.status, `${c.name}: ${JSON.stringify(res.body)}`).toBe(200)
    }
  })

  describe('バッチの対象（listActiveHotelsForJobService）', () => {
    const JOB_TENANTS = {
      active: `${PREFIX}-job-active`,
      suspended: `${PREFIX}-job-suspended`,
      expiredTrial: `${PREFIX}-job-expired-trial`,
      liveTrial: `${PREFIX}-job-live-trial`,
    }
    const hotelOf = (tenantId: string) => `${tenantId}-hotel`
    const DELETED_HOTEL = `${JOB_TENANTS.active}-deleted-hotel`

    beforeAll(async () => {
      const now = Date.now()
      await prisma.tenant.createMany({
        data: [
          { id: JOB_TENANTS.active, code: JOB_TENANTS.active, name: '契約中' },
          { id: JOB_TENANTS.suspended, code: JOB_TENANTS.suspended, name: '契約停止', isActive: false },
          {
            id: JOB_TENANTS.expiredTrial,
            code: JOB_TENANTS.expiredTrial,
            name: '期限切れトライアル',
            trialExpiresAt: new Date(now - 60_000),
          },
          {
            id: JOB_TENANTS.liveTrial,
            code: JOB_TENANTS.liveTrial,
            name: '期間中のトライアル',
            trialExpiresAt: new Date(now + 86_400_000),
          },
        ],
      })
      await prisma.hotel.createMany({
        data: [
          ...Object.values(JOB_TENANTS).map((tenantId) => ({ id: hotelOf(tenantId), tenantId, name: tenantId, totalRooms: 10 })),
          { id: DELETED_HOTEL, tenantId: JOB_TENANTS.active, name: '削除済み', totalRooms: 10, isActive: false },
        ],
      })
    })

    it('契約停止のテナント・期限切れのトライアル・削除したホテルは対象にしない', async () => {
      const { listActiveHotelsForJobService } = await import('../services/hotelsService.js')
      const ids = (await listActiveHotelsForJobService())
        .map((h) => h.id)
        .filter((id) => id.startsWith(`${PREFIX}-job-`))
        .sort()
      expect(ids).toEqual([hotelOf(JOB_TENANTS.active), hotelOf(JOB_TENANTS.liveTrial)].sort())
    })

    it('テナントを停止すると、次の実行から対象から外れる', async () => {
      const { listActiveHotelsForJobService } = await import('../services/hotelsService.js')
      await prisma.tenant.update({ where: { id: JOB_TENANTS.liveTrial }, data: { isActive: false } })
      const ids = (await listActiveHotelsForJobService()).map((h) => h.id)
      expect(ids).not.toContain(hotelOf(JOB_TENANTS.liveTrial))
      expect(ids).toContain(hotelOf(JOB_TENANTS.active))
    })
  })
})
