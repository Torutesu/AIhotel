import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// イベントの同時更新の統合テスト。片方の更新が古い行を見たまま通っても、
// 開始日と終了日が逆転した行を残さないことを確かめる。
// DATABASE_URL が無ければスキップする。データはプレフィクス evrace で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'evrace'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`
const MANAGER = `${PREFIX}-manager@example.com`
const PASSWORD = 'Test123456!'
const day = (iso: string) => new Date(`${iso}T00:00:00Z`)

describeIntegration('イベントの同時更新', () => {
  let app: Express
  let prisma: PrismaClient
  let token: string

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: TENANT }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.event.deleteMany({ where: { hotelId: HOTEL } })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: TENANT } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: HOTEL, totalRooms: 20 } })
    await prisma.user.create({
      data: { email: MANAGER, password: await bcrypt.hash(PASSWORD, 10), name: 'm', role: 'MANAGER', tenantId: TENANT, hotelId: HOTEL },
    })
    const login = await request(app).post('/api/v1/auth/login').send({ email: MANAGER, password: PASSWORD })
    expect(login.status, JSON.stringify(login.body)).toBe(200)
    token = login.body.data.tokens.accessToken
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  async function waitForEventLockWaiter() {
    for (let attempt = 0; attempt < 100; attempt++) {
      const rows = await prisma.$queryRaw<Array<{ count: number }>>`
        SELECT count(*)::int AS count
        FROM pg_stat_activity
        WHERE datname = current_database()
          AND pid <> pg_backend_pid()
          AND wait_event_type = 'Lock'
          AND query ILIKE '%Event%'
      `
      if ((rows[0]?.count ?? 0) > 0) return
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    throw new Error('イベント更新がロック待ちになりませんでした')
  }

  it('終了日を先に縮める更新と開始日を後ろへ動かす更新が重なっても期間を逆転させない', async () => {
    const event = await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '同時更新のイベント',
        type: 'festival',
        startDate: day('2030-01-10'),
        endDate: day('2030-01-15'),
      },
    })

    let updateStarted!: () => void
    let releaseLock!: () => void
    const started = new Promise<void>((resolve) => { updateStarted = resolve })
    const hold = new Promise<void>((resolve) => { releaseLock = resolve })
    // 1件目の更新がコミット前に終了日を 1/12 へ縮め、行ロックを持ったまま待つ。
    // 2件目は古い終了日 1/15 ではなく、この新しい値を見て検査しなければならない。
    const blocker = prisma.$transaction(async (tx) => {
      await tx.event.update({ where: { id: event.id }, data: { endDate: day('2030-01-12') } })
      updateStarted()
      await hold
    })

    await started
    const responsePromise = request(app)
      .put(`/api/v1/events/${event.id}`)
      .query({ hotelId: HOTEL })
      .set('Authorization', `Bearer ${token}`)
      .send({ startDate: '2030-01-14' })
      .then((res) => res)
    await waitForEventLockWaiter()
    releaseLock()

    const response = await responsePromise
    await blocker
    expect(response.status, JSON.stringify(response.body)).toBe(400)
    const after = await prisma.event.findUniqueOrThrow({ where: { id: event.id } })
    expect(after.startDate).toEqual(day('2030-01-10'))
    expect(after.endDate).toEqual(day('2030-01-12'))
  })
})
