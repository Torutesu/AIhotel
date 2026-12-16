import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// 休前日・休日の指定（日の区分の手動指定）の統合テスト。
// - 指定は MANAGER 以上、閲覧は全ロール。他テナントのホテルには指定も閲覧もできない
// - dayClass: null で指定を外す。作成・変更・解除は監査ログに残る
// - 料金カレンダーの日に、指定を反映した特日の名前と指定した区分が載る
//
// DATABASE_URL が無ければスキップする。データはプレフィクス dctest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'dctest'
const PASSWORD = 'Test123456!'
const TENANT = `${PREFIX}-tenant`
const OTHER_TENANT = `${PREFIX}-tenant-b`
const HOTEL = `${PREFIX}-hotel`
const OTHER_HOTEL = `${PREFIX}-hotel-b`
const MANAGER = `${PREFIX}-manager@example.com`
const OPERATOR = `${PREFIX}-operator@example.com`
const OTHER_MANAGER = `${PREFIX}-manager-b@example.com`

describeIntegration('休前日・休日の指定', () => {
  let app: Express
  let prisma: PrismaClient
  const tokens: Record<string, string> = {}

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: { startsWith: PREFIX } }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
  }

  async function login(email: string) {
    const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return res.body.data.tokens.accessToken as string
  }

  const put = (body: object, token = tokens.manager) =>
    request(app).put('/api/v1/settings/day-classes').set('Authorization', `Bearer ${token}`).send(body)
  const list = (hotelId = HOTEL, token = tokens.manager) =>
    request(app)
      .get('/api/v1/settings/day-classes')
      .query({ hotelId, from: '2026-06-01', to: '2026-06-30' })
      .set('Authorization', `Bearer ${token}`)

  const dayClassLockKey = (date: string) => `${HOTEL}:${date}`

  async function holdDayClassLock(date: string) {
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const key = dayClassLockKey(date)
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('day-class-write'), hashtext(${key}))`
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])
    return { lockTx, releaseLock }
  }

  async function waitForDayClassWaiter(date: string) {
    const key = dayClassLockKey(date)
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('day-class-write')
          AND objid = hashtext(${key})
          AND NOT granted
      `
      if (waiting.length > 0) return
      if (attempt === 99) throw new Error('日の区分の指定がロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()
    for (const [tenantId, hotelId] of [
      [TENANT, HOTEL],
      [OTHER_TENANT, OTHER_HOTEL],
    ] as const) {
      await prisma.tenant.create({ data: { id: tenantId, code: tenantId, name: tenantId } })
      await prisma.hotel.create({ data: { id: hotelId, tenantId, name: hotelId, totalRooms: 100 } })
    }
    const password = await bcrypt.hash(PASSWORD, 10)
    await prisma.user.createMany({
      data: [
        { email: MANAGER, password, name: 'マネージャー', role: 'MANAGER', tenantId: TENANT },
        { email: OPERATOR, password, name: 'オペレーター', role: 'OPERATOR', tenantId: TENANT },
        { email: OTHER_MANAGER, password, name: '他テナント', role: 'MANAGER', tenantId: OTHER_TENANT },
      ],
    })
    tokens.manager = await login(MANAGER)
    tokens.operator = await login(OPERATOR)
    tokens.other = await login(OTHER_MANAGER)
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('MANAGER が指定・変更・解除でき、監査ログに残る。OPERATOR は見るだけ', async () => {
    expect((await put({ hotelId: HOTEL, date: '2026-06-10', dayClass: 'HOLIDAY_EVE' }, tokens.operator)).status).toBe(403)

    const created = await put({ hotelId: HOTEL, date: '2026-06-10', dayClass: 'HOLIDAY_EVE', note: '地元の祭り' })
    expect(created.status, JSON.stringify(created.body)).toBe(200)
    expect(created.body.data).toMatchObject({ date: '2026-06-10', dayClass: 'HOLIDAY_EVE', note: '地元の祭り' })

    const updated = await put({ hotelId: HOTEL, date: '2026-06-10', dayClass: 'HOLIDAY' })
    expect(updated.body.data).toMatchObject({ dayClass: 'HOLIDAY', note: null })
    await put({ hotelId: HOTEL, date: '2026-06-12', dayClass: 'WEEKDAY' })

    const seen = await list(HOTEL, tokens.operator)
    expect(seen.status).toBe(200)
    expect(seen.body.data.map((o: { date: string; dayClass: string }) => [o.date, o.dayClass])).toEqual([
      ['2026-06-10', 'HOLIDAY'],
      ['2026-06-12', 'WEEKDAY'],
    ])

    const removed = await put({ hotelId: HOTEL, date: '2026-06-12', dayClass: null })
    expect(removed.body.data).toEqual({ hotelId: HOTEL, date: '2026-06-12', dayClass: null })
    // 指定の無い日を外しても何もしない（監査ログも書かない）
    expect((await put({ hotelId: HOTEL, date: '2026-06-20', dayClass: null })).status).toBe(200)

    const logs = await prisma.auditLog.findMany({ where: { tenantId: TENANT, entity: 'DayClassOverride' }, orderBy: { createdAt: 'asc' } })
    expect(logs.map((l) => l.action)).toEqual(['CREATE', 'UPDATE', 'CREATE', 'DELETE'])
  })

  it('指定がロックを待っている間に同じ日が作られても、監査ログを更新として残す', async () => {
    const date = '2026-06-18'
    const day = new Date(`${date}T00:00:00Z`)
    await prisma.dayClassOverride.deleteMany({ where: { hotelId: HOTEL, date: day } })
    const { lockTx, releaseLock } = await holdDayClassLock(date)
    try {
      const saving = put({ hotelId: HOTEL, date, dayClass: 'HOLIDAY' }).then((res) => res)
      await waitForDayClassWaiter(date)
      const existing = await prisma.dayClassOverride.create({
        data: { tenantId: TENANT, hotelId: HOTEL, date: day, dayClass: 'HOLIDAY_EVE' },
      })
      releaseLock()

      const res = await saving
      await lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const log = await prisma.auditLog.findFirstOrThrow({
        where: { tenantId: TENANT, entity: 'DayClassOverride', entityId: existing.id },
        orderBy: { createdAt: 'desc' },
      })
      expect(log.action).toBe('UPDATE')
      expect(log.oldValue).toMatchObject({ dayClass: 'HOLIDAY_EVE' })
    } finally {
      releaseLock()
      await prisma.dayClassOverride.deleteMany({ where: { hotelId: HOTEL, date: day } })
    }
  })

  it('他テナントのホテルには指定も閲覧もできない', async () => {
    expect((await put({ hotelId: HOTEL, date: '2026-06-15', dayClass: 'HOLIDAY' }, tokens.other)).status).toBe(403)
    expect((await list(HOTEL, tokens.other)).status).toBe(403)
    expect(await prisma.dayClassOverride.count({ where: { hotelId: HOTEL, date: new Date('2026-06-15T00:00:00Z') } })).toBe(0)
  })

  it('入力を確かめる（存在しない日付・知らない区分）', async () => {
    expect((await put({ hotelId: HOTEL, date: '2026-02-30', dayClass: 'HOLIDAY' })).status).toBe(400)
    expect((await put({ hotelId: HOTEL, date: '2026-06-15', dayClass: 'SUNDAY' })).status).toBe(400)
  })

  it('料金カレンダーの日に、指定を反映した特日と指定した区分が載る', async () => {
    const res = await request(app)
      .get('/api/v1/pricing/calendar')
      .query({ hotelId: HOTEL, year: 2026, month: 6 })
      .set('Authorization', `Bearer ${tokens.manager}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const byDate = new Map(res.body.data.calendar.map((d: { date: string }) => [d.date, d]))
    expect(byDate.get('2026-06-10')).toMatchObject({ dayClass: 'HOLIDAY', specialDay: '休日（指定）' })
    // 休日に指定した日の前の泊は祝前日
    expect(byDate.get('2026-06-09')).toMatchObject({ dayClass: null, specialDay: '祝前日' })
    expect(byDate.get('2026-06-12')).toMatchObject({ dayClass: null, specialDay: null })
  })
})
