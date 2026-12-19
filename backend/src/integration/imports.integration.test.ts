import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// 日次実績の取り込み（#82）の統合テスト。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス itst）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'itst'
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

const ROWS = [
  { date: '2026-08-01', soldRooms: 80, totalRevenue: 1_600_000, guests: 150 },
  { date: '2026-08-02', soldRooms: 50, totalRevenue: 900_000 },
]

describeIntegration('日次実績の取り込み（#82）', () => {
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

  const post = (token: string, body: object) =>
    request(app).post('/api/v1/imports/daily-data').set('Authorization', `Bearer ${token}`).send(body)

  const rowsInDb = () =>
    prisma.dailyData.findMany({ where: { hotelId: HOTEL_A }, orderBy: { date: 'asc' } })

  async function holdDailyDataImportLock() {
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('daily-data-import'), hashtext(${HOTEL_A}))`
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])
    return { lockTx, releaseLock }
  }

  async function waitForDailyDataImportWaiter() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('daily-data-import')
          AND objid = hashtext(${HOTEL_A})
          AND NOT granted
      `
      if (waiting.length > 0) return
      if (attempt === 99) throw new Error('日次実績の取り込みがロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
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
      await prisma.hotel.create({ data: { id: hotelId, tenantId, name: hotelId, totalRooms: 100 } })
    }
    await prisma.user.createMany({
      data: [
        { email: EMAILS.manager, password, name: 'm', role: 'MANAGER', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.operator, password, name: 'o', role: 'OPERATOR', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.otherManager, password, name: 'b', role: 'MANAGER', tenantId: TENANT_B, hotelId: HOTEL_B },
      ],
    })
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

  it('オペレーターと他テナントのマネージャーは取り込めない', async () => {
    expect((await post(tokens.operator, { hotelId: HOTEL_A, rows: ROWS })).status).toBe(403)
    expect((await post(tokens.otherManager, { hotelId: HOTEL_A, rows: ROWS })).status).toBe(403)
  })

  it('dryRun は件数だけ返して書き込まない', async () => {
    const res = await post(tokens.manager, { hotelId: HOTEL_A, rows: ROWS, dryRun: true })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data).toMatchObject({ dryRun: true, total: 2, created: 2, updated: 0 })
    expect(await rowsInDb()).toHaveLength(0)
  })

  it('dryRun の綴り違いを黙って無視して書き込まない', async () => {
    const res = await post(tokens.manager, { hotelId: HOTEL_A, rows: [{ date: '2026-08-10', soldRooms: 1, totalRevenue: 1000 }], dryrun: true })
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(await rowsInDb()).toHaveLength(0)
  })

  it('取り込むと KPI を算出して保存し、同じ内容を2回取り込んでも結果が変わらない', async () => {
    const first = await post(tokens.manager, { hotelId: HOTEL_A, rows: ROWS })
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.data).toMatchObject({ created: 2, updated: 0, startDate: '2026-08-01', endDate: '2026-08-02' })

    const second = await post(tokens.manager, { hotelId: HOTEL_A, rows: ROWS })
    expect(second.body.data).toMatchObject({ created: 0, updated: 2 })

    const saved = await rowsInDb()
    expect(saved).toHaveLength(2)
    expect(saved[0]).toMatchObject({ soldRooms: 80, totalRevenue: 1_600_000, guests: 150, occupancy: 0.8, adr: 20_000, revPar: 16_000 })
    expect(saved[1]).toMatchObject({ guests: null, occupancy: 0.5, adr: 18_000 })
  })

  it('取り込みがロックを待っている間に同じ日付が作られても作成・更新件数がずれない', async () => {
    const date = '2026-08-10'
    await prisma.dailyData.deleteMany({ where: { hotelId: HOTEL_A, date: new Date(`${date}T00:00:00Z`) } })
    const { lockTx, releaseLock } = await holdDailyDataImportLock()
    try {
      const importing = post(tokens.manager, {
        hotelId: HOTEL_A,
        rows: [{ date, soldRooms: 20, totalRevenue: 200_000 }],
      }).then((res) => res)
      await waitForDailyDataImportWaiter()
      await prisma.dailyData.create({
        data: {
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
          date: new Date(`${date}T00:00:00Z`),
          soldRooms: 10,
          totalRevenue: 100_000,
          availableRooms: 100,
        },
      })
      releaseLock()

      const res = await importing
      await lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data).toMatchObject({ total: 1, created: 0, updated: 1 })
    } finally {
      releaseLock()
      await prisma.dailyData.deleteMany({ where: { hotelId: HOTEL_A, date: new Date(`${date}T00:00:00Z`) } })
    }
  })

  it('不正な行を含むファイルは1行も書き込まず、行番号つきのエラーを返す', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-03', soldRooms: 10, totalRevenue: 100_000 },
        { date: '2026-08-04', soldRooms: 101, totalRevenue: 100_000 },
      ],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual([
      { field: 'rows.1.soldRooms', message: '販売室数 101 がホテルの客室数 100 を超えています' },
    ])
    expect(await rowsInDb()).toHaveLength(2)
  })

  it('販売室数が販売可能室数を超える行は1行も書き込まず弾く', async () => {
    await prisma.roomClosure.create({
      data: {
        tenantId: TENANT_A,
        hotelId: HOTEL_A,
        startDate: new Date('2026-08-21T00:00:00Z'),
        endDate: new Date('2026-08-21T00:00:00Z'),
        rooms: 60,
      },
    })
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-20', soldRooms: 50, totalRevenue: 100_000, availableRooms: 40 },
        { date: '2026-08-21', soldRooms: 50, totalRevenue: 100_000 },
      ],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.errors).toEqual([
      { field: 'rows.0.soldRooms', message: '販売室数 50 が販売可能室数 40 を超えています' },
      { field: 'rows.1.soldRooms', message: '販売室数 50 が販売可能室数 40 を超えています' },
    ])
    expect(await prisma.dailyData.count({
      where: { hotelId: HOTEL_A, date: { in: [new Date('2026-08-20T00:00:00Z'), new Date('2026-08-21T00:00:00Z')] } },
    })).toBe(0)
  })

  it('販売停止の登録と取り込みを直列化する', async () => {
    const date = '2026-08-22'
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-closure-write'), hashtext(${HOTEL_A}))`
      await tx.roomClosure.create({
        data: {
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
          startDate: new Date(`${date}T00:00:00Z`),
          endDate: new Date(`${date}T00:00:00Z`),
          rooms: 60,
        },
      })
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])

    try {
      const importing = post(tokens.manager, {
        hotelId: HOTEL_A,
        rows: [{ date, soldRooms: 50, totalRevenue: 100_000 }],
      }).then((res) => res)
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
          SELECT granted
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND classid = hashtext('room-closure-write')
            AND objid = hashtext(${HOTEL_A})
            AND NOT granted
        `
        if (waiting.length > 0) break
        if (attempt === 99) throw new Error('取り込みが販売停止のロックを待ちませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      releaseLock()
      const res = await importing
      await lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(res.body.errors).toEqual([
        { field: 'rows.0.soldRooms', message: '販売室数 50 が販売可能室数 40 を超えています' },
      ])
      expect(await prisma.dailyData.count({ where: { hotelId: HOTEL_A, date: new Date(`${date}T00:00:00Z`) } })).toBe(0)
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
      await prisma.roomClosure.deleteMany({ where: { hotelId: HOTEL_A, startDate: new Date(`${date}T00:00:00Z`) } })
    }
  })

  it('客室数の更新と取り込みを直列化する', async () => {
    const date = '2026-08-24'
    const before = await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL_A }, select: { totalRooms: true } })
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Hotel" WHERE "id" = ${HOTEL_A} FOR UPDATE`
      await tx.hotel.update({ where: { id: HOTEL_A }, data: { totalRooms: 40 } })
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])

    try {
      let settled = false
      const importing = post(tokens.manager, {
        hotelId: HOTEL_A,
        rows: [{ date, soldRooms: 50, totalRevenue: 100_000 }],
      }).then((res) => {
        settled = true
        return res
      })
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ pid: number }>>`
          SELECT pid
          FROM pg_stat_activity
          WHERE datname = current_database()
            AND pid <> pg_backend_pid()
            AND wait_event_type = 'Lock'
            AND query LIKE '%"totalRooms"%'
        `
        if (waiting.length > 0) break
        if (settled || attempt === 99) throw new Error('取り込みがホテル行のロックを待ちませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      releaseLock()
      const res = await importing
      await lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(res.body.errors).toEqual([
        { field: 'rows.0.soldRooms', message: '販売室数 50 がホテルの客室数 40 を超えています' },
      ])
      expect(await prisma.dailyData.count({ where: { hotelId: HOTEL_A, date: new Date(`${date}T00:00:00Z`) } })).toBe(0)
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
      await prisma.hotel.update({ where: { id: HOTEL_A }, data: { totalRooms: before.totalRooms } })
    }
  })

  it('形式の誤り（存在しない日付）はスキーマで弾く', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-02-30', soldRooms: 1, totalRevenue: 1 }],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors[0]).toMatchObject({ field: 'rows.0.date', message: '存在しない日付です' })
  })

  it('未来の日付の実績は1行も書き込まず弾く', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-03', soldRooms: 10, totalRevenue: 100_000 },
        { date: '2099-01-01', soldRooms: 10, totalRevenue: 100_000 },
      ],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual([
      { field: 'rows.1.date', message: expect.stringContaining('実績は今日まで') },
    ])
    expect(await prisma.dailyData.count({ where: { hotelId: HOTEL_A, date: new Date('2026-08-03T00:00:00Z') } })).toBe(0)
  })
})
