import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// 販売可能室数（はいむるぶし導入計画 P1-3）・年度の起算月（P1-12）・先の日の予約の単価（P2-6）の統合テスト。
// - 販売停止の登録は MANAGER 以上。客室数を超えて止められない。PMS から入ったものは画面で直せない
// - 取得 PC からの取り込みは番号で更新し、範囲にかかって送られなかったものは解除する
// - 日次実績の稼働率・RevPAR は販売可能室数で割る
// - 価格カレンダーの先の日の稼働率は販売可能室数で割り、予約の ADR・売上は予約明細から出す
// - 年度累計はホテルの起算月から
//
// DATABASE_URL が無ければスキップする。データはプレフィクス rctest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'rctest'
const PASSWORD = 'Test123456'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`
const MANAGER = `${PREFIX}-manager@example.com`
const OPERATOR = `${PREFIX}-operator@example.com`
const ADMIN = `${PREFIX}-admin@example.com`

const DAY_MS = 86_400_000
const iso = (d: Date) => d.toISOString().slice(0, 10)
function jstToday() {
  const now = new Date(Date.now() + 9 * 3_600_000)
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

describeIntegration('販売可能室数・年度の起算月・先の日の予約の単価', () => {
  let app: Express
  let prisma: PrismaClient
  const tokens: Record<string, string> = {}
  let roomTypeId = ''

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

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: 'テナント' } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: 'ホテル', totalRooms: 100 } })
    roomTypeId = (await prisma.roomType.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: 'ツイン', code: 'TWN', capacity: 2, count: 20 } })).id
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

  const closures = (token = tokens.manager) =>
    request(app).get('/api/v1/settings/room-closures').query({ hotelId: HOTEL, from: '2026-01-01' }).set('Authorization', `Bearer ${token}`)

  async function holdRoomClosureLock() {
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-closure-write'), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])
    return { lockTx, releaseLock }
  }

  it('MANAGER が登録・更新・削除でき、OPERATOR は見るだけ。客室数は超えられない', async () => {
    const forbidden = await request(app)
      .post('/api/v1/settings/room-closures')
      .set('Authorization', `Bearer ${tokens.operator}`)
      .send({ hotelId: HOTEL, startDate: '2026-11-01', endDate: '2026-11-03', rooms: 5 })
    expect(forbidden.status).toBe(403)

    const created = await request(app)
      .post('/api/v1/settings/room-closures')
      .set('Authorization', `Bearer ${tokens.manager}`)
      .send({ hotelId: HOTEL, startDate: '2026-11-01', endDate: '2026-11-03', rooms: 10, reason: '空調の故障' })
    expect(created.status, JSON.stringify(created.body)).toBe(201)
    expect(created.body.data).toMatchObject({ kind: 'OUT_OF_ORDER', rooms: 10, fromPms: false })

    // タイプの室数（20）を超えて止められない
    const tooMany = await request(app)
      .post('/api/v1/settings/room-closures')
      .set('Authorization', `Bearer ${tokens.manager}`)
      .send({ hotelId: HOTEL, roomTypeId, startDate: '2026-11-02', endDate: '2026-11-02', rooms: 21 })
    expect(tooMany.status).toBe(400)
    // ホテル全体の停止もそのタイプで使える室数から引く（20 - 10 = 10 まで）
    const typeOverlap = await request(app)
      .post('/api/v1/settings/room-closures')
      .set('Authorization', `Bearer ${tokens.manager}`)
      .send({ hotelId: HOTEL, roomTypeId, startDate: '2026-11-02', endDate: '2026-11-02', rooms: 11 })
    expect(typeOverlap.status).toBe(400)
    // 重なる日の合計が客室数を超えても止められない
    const overlap = await request(app)
      .post('/api/v1/settings/room-closures')
      .set('Authorization', `Bearer ${tokens.manager}`)
      .send({ hotelId: HOTEL, startDate: '2026-11-03', endDate: '2026-11-03', rooms: 91, kind: 'CLOSED' })
    expect(overlap.status).toBe(400)

    const updated = await request(app)
      .put(`/api/v1/settings/room-closures/${created.body.data.id}`)
      .set('Authorization', `Bearer ${tokens.manager}`)
      .send({ hotelId: HOTEL, startDate: '2026-11-01', endDate: '2026-11-02', rooms: 20, kind: 'RENOVATION' })
    expect(updated.status, JSON.stringify(updated.body)).toBe(200)
    expect(updated.body.data).toMatchObject({ endDate: '2026-11-02', rooms: 20, kind: 'RENOVATION' })

    const list = await closures(tokens.operator)
    expect(list.status).toBe(200)
    expect(list.body.data).toHaveLength(1)
    const audits = await prisma.auditLog.count({ where: { tenantId: TENANT, entity: 'RoomClosure' } })
    expect(audits).toBe(2)
  })

  it('同時登録では客室数を超える停止を作らない', async () => {
    const create = () =>
      request(app)
        .post('/api/v1/settings/room-closures')
        .set('Authorization', `Bearer ${tokens.manager}`)
        .send({ hotelId: HOTEL, startDate: '2027-01-10', endDate: '2027-02-08', rooms: 20 })

    const results = await Promise.all(Array.from({ length: 10 }, () => create()))

    expect(results.filter((r) => r.status === 201)).toHaveLength(5)
    expect(results.filter((r) => r.status === 400)).toHaveLength(5)
    expect(
      await prisma.roomClosure.count({
        where: {
          hotelId: HOTEL,
          startDate: new Date('2027-01-10T00:00:00Z'),
          endDate: new Date('2027-02-08T00:00:00Z'),
        },
      })
    ).toBe(5)
    // 今日を基準に先の日を見る後のテストと期間が重なるので、残さない
    await prisma.roomClosure.deleteMany({
      where: { hotelId: HOTEL, startDate: new Date('2027-01-10T00:00:00Z'), endDate: new Date('2027-02-08T00:00:00Z') },
    })
  })

  it('削除も登録・更新と同じ鍵で直列化する', async () => {
    const row = await prisma.roomClosure.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        startDate: new Date('2027-03-01T00:00:00Z'),
        endDate: new Date('2027-03-01T00:00:00Z'),
        rooms: 1,
      },
    })
    const { lockTx, releaseLock } = await holdRoomClosureLock()
    try {
      let settled = false
      const deleting = request(app)
        .delete(`/api/v1/settings/room-closures/${row.id}`)
        .query({ hotelId: HOTEL })
        .set('Authorization', `Bearer ${tokens.manager}`)
        .then((res) => {
          settled = true
          return res
        })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(settled).toBe(false)
      releaseLock()
      const res = await deleting
      await lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await prisma.roomClosure.count({ where: { id: row.id } })).toBe(0)
    } finally {
      releaseLock()
      await prisma.roomClosure.deleteMany({ where: { id: row.id } })
    }
  })

  it('日次実績の稼働率・RevPAR は販売可能室数で割る。送った販売可能室数があればそれを使う', async () => {
    const res = await request(app)
      .post('/api/v1/imports/daily-data')
      .set('Authorization', `Bearer ${tokens.manager}`)
      .send({
        hotelId: HOTEL,
        rows: [
          { date: '2026-11-01', soldRooms: 60, totalRevenue: 1_200_000 }, // 100 − 20 = 80
          { date: '2026-11-05', soldRooms: 60, totalRevenue: 1_200_000, availableRooms: 95 },
          { date: '2026-11-06', soldRooms: 60, totalRevenue: 1_200_000 },
        ],
      })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const rows = await prisma.dailyData.findMany({ where: { hotelId: HOTEL }, orderBy: { date: 'asc' } })
    expect(rows.map((r) => [iso(r.date), r.availableRooms, r.occupancy, r.revPar])).toEqual([
      ['2026-11-01', 80, 0.75, 15000],
      ['2026-11-05', 95, 0.632, 12632],
      ['2026-11-06', 100, 0.6, 12000],
    ])
  })

  it('取得 PC の取り込みは番号で更新し、範囲にかかって送られなかった PMS の登録を解除する。画面では直せない', async () => {
    const key = (
      await request(app).post('/api/v1/settings/integration-keys').set('Authorization', `Bearer ${tokens.admin}`).send({ hotelId: HOTEL, name: '取得PC' })
    ).body.data.key as string
    const send = (rows: unknown[], dryRun = false) =>
      request(app)
        .post('/api/v1/integrations/imports/room-closures')
        .set('Authorization', `Bearer ${key}`)
        .send({ replaceFrom: '2026-12-01', replaceTo: '2026-12-31', rows, dryRun })
    const first = await send([
      { externalCode: '301', roomTypeCode: 'twn', startDate: '2026-12-01', endDate: '2026-12-10', rooms: 1 },
      { externalCode: '302', startDate: '2026-12-05', endDate: '2026-12-06', rooms: 1 },
    ])
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.data).toMatchObject({ created: 2, updated: 0, removed: 0 })

    const second = await send([{ externalCode: '301', roomTypeCode: 'TWN', startDate: '2026-12-01', endDate: '2026-12-03', rooms: 1 }])
    expect(second.status, JSON.stringify(second.body)).toBe(200)
    expect(second.body.data).toMatchObject({ created: 0, updated: 1, removed: 1 })
    const pms = (await closures()).body.data.filter((c: { fromPms: boolean }) => c.fromPms)
    expect(pms).toHaveLength(1)
    expect(pms[0]).toMatchObject({ endDate: '2026-12-03', roomTypeName: 'ツイン' })

    const del = await request(app)
      .delete(`/api/v1/settings/room-closures/${pms[0].id}`)
      .query({ hotelId: HOTEL })
      .set('Authorization', `Bearer ${tokens.manager}`)
    expect(del.status).toBe(400)

    const preview = await send([], true)
    expect(preview.status, JSON.stringify(preview.body)).toBe(200)
    expect(preview.body.data).toMatchObject({ created: 0, updated: 0, removed: 1 })
    expect((await closures()).body.data.filter((c: { fromPms: boolean }) => c.fromPms)).toHaveLength(1)

    const cleared = await send([])
    expect(cleared.status, JSON.stringify(cleared.body)).toBe(200)
    expect(cleared.body.data).toMatchObject({ created: 0, updated: 0, removed: 1 })
    expect((await closures()).body.data.filter((c: { fromPms: boolean }) => c.fromPms)).toHaveLength(0)

    // 登録の無い部屋タイプは行のエラー
    const bad = await send([{ externalCode: '303', roomTypeCode: 'NOPE', startDate: '2026-12-01', endDate: '2026-12-01', rooms: 1 }])
    expect(bad.status).toBe(400)
    const run = await prisma.integrationRun.findFirst({ where: { hotelId: HOTEL, kind: 'room-closures', status: 'FAILED' } })
    expect(run).not.toBeNull()
  })

  it('部屋タイプ室数の更新と販売停止取り込みを直列化する', async () => {
    const key = (
      await request(app).post('/api/v1/settings/integration-keys').set('Authorization', `Bearer ${tokens.admin}`).send({ hotelId: HOTEL, name: '取得PC-室数更新' })
    ).body.data.key as string
    const roomType = await prisma.roomType.findFirstOrThrow({ where: { hotelId: HOTEL, code: 'TWN' } })

    // 室数20→5の変更がコミットされる前に取り込みが入る。更新側のロックを見ないと、
    // 古い20室で検査した10室の停止が保存され、コミット後はタイプ室数5室を超える
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-type-create'), hashtext(${HOTEL}))`
      await tx.roomType.update({ where: { id: roomType.id }, data: { count: 5 } })
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])

    try {
      const importing = request(app)
        .post('/api/v1/integrations/imports/room-closures')
        .set('Authorization', `Bearer ${key}`)
        .send({
          replaceFrom: '2028-01-10',
          replaceTo: '2028-01-10',
          rows: [{ externalCode: 'type-count-race', roomTypeCode: 'TWN', startDate: '2028-01-10', endDate: '2028-01-10', rooms: 10 }],
        })
        .then((res) => res)
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
          SELECT granted
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND classid = hashtext('room-type-create')
            AND objid = hashtext(${HOTEL})
            AND NOT granted
        `
        if (waiting.length > 0) break
        if (attempt === 99) throw new Error('販売停止取り込みが部屋タイプのロックを待ちませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      releaseLock()
      const res = await importing
      await lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(await prisma.roomClosure.count({ where: { hotelId: HOTEL, externalCode: 'type-count-race' } })).toBe(0)
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
      await prisma.roomType.update({ where: { id: roomType.id }, data: { count: 20 } })
      await prisma.roomClosure.deleteMany({ where: { hotelId: HOTEL, externalCode: 'type-count-race' } })
    }
  })

  it('客室数の更新と販売停止取り込みを直列化する', async () => {
    const key = (
      await request(app).post('/api/v1/settings/integration-keys').set('Authorization', `Bearer ${tokens.admin}`).send({ hotelId: HOTEL, name: '取得PC-客室数更新' })
    ).body.data.key as string
    const before = await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL }, select: { totalRooms: true } })
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "Hotel" WHERE "id" = ${HOTEL} FOR UPDATE`
      await tx.hotel.update({ where: { id: HOTEL }, data: { totalRooms: 40 } })
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])

    try {
      let settled = false
      const importing = request(app)
        .post('/api/v1/integrations/imports/room-closures')
        .set('Authorization', `Bearer ${key}`)
        .send({
          replaceFrom: '2028-02-10',
          replaceTo: '2028-02-10',
          rows: [{ externalCode: 'total-count-race', startDate: '2028-02-10', endDate: '2028-02-10', rooms: 50 }],
        })
        .then((res) => {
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
        if (settled || attempt === 99) throw new Error('販売停止取り込みがホテル行のロックを待ちませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      releaseLock()
      const res = await importing
      await lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(await prisma.roomClosure.count({ where: { hotelId: HOTEL, externalCode: 'total-count-race' } })).toBe(0)
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
      await prisma.hotel.update({ where: { id: HOTEL }, data: { totalRooms: before.totalRooms } })
      await prisma.roomClosure.deleteMany({ where: { hotelId: HOTEL, externalCode: 'total-count-race' } })
    }
  })

  it('価格カレンダーの先の日は販売可能室数で割り、予約の ADR・売上を予約明細から出す', async () => {
    const today = jstToday()
    const stay = new Date(today.getTime() + 20 * DAY_MS)
    await prisma.roomClosure.create({
      data: { tenantId: TENANT, hotelId: HOTEL, startDate: stay, endDate: stay, rooms: 50, kind: 'CLOSED' },
    })
    await prisma.bookingCurveData.create({
      data: { tenantId: TENANT, hotelId: HOTEL, stayDate: stay, daysBefore: 20, roomsBooked: 10, capturedAt: today },
    })
    await prisma.reservation.createMany({
      data: [
        { tenantId: TENANT, hotelId: HOTEL, bookedDate: today, checkInDate: stay, nights: 2, rooms: 2, revenue: 80_000 },
        { tenantId: TENANT, hotelId: HOTEL, bookedDate: today, checkInDate: stay, nights: 1, rooms: 1, revenue: 25_000 },
        { tenantId: TENANT, hotelId: HOTEL, bookedDate: today, checkInDate: stay, nights: 1, rooms: 4, revenue: null },
        { tenantId: TENANT, hotelId: HOTEL, bookedDate: today, checkInDate: stay, nights: 1, rooms: 5, revenue: 0, usage: 'HOUSE_USE' },
        { tenantId: TENANT, hotelId: HOTEL, bookedDate: today, checkInDate: stay, nights: 1, rooms: 3, revenue: 90_000, cancelledDate: today },
      ],
    })
    const res = await request(app)
      .get('/api/v1/pricing/calendar')
      .query({ hotelId: HOTEL, year: stay.getUTCFullYear(), month: stay.getUTCMonth() + 1 })
      .set('Authorization', `Bearer ${tokens.manager}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const day = res.body.data.calendar.find((d: { date: string }) => d.date === iso(stay))
    expect(day).toMatchObject({ availableRooms: 50, onHandRooms: 10, currentOccupancy: 0.2, currentRevenue: 65000, currentRevenueRooms: 3, onHandAdr: 21667 })
  })

  it('予約の無い先の日は価格カレンダーの現在売上を0にする', async () => {
    const today = jstToday()
    const stay = new Date(today.getTime() + 25 * DAY_MS)
    await prisma.bookingCurveData.create({
      data: { tenantId: TENANT, hotelId: HOTEL, stayDate: stay, daysBefore: 25, roomsBooked: 0, capturedAt: today },
    })
    const res = await request(app)
      .get('/api/v1/pricing/calendar')
      .query({ hotelId: HOTEL, year: stay.getUTCFullYear(), month: stay.getUTCMonth() + 1 })
      .set('Authorization', `Bearer ${tokens.manager}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const day = res.body.data.calendar.find((d: { date: string }) => d.date === iso(stay))
    expect(day).toMatchObject({ onHandRooms: 0, currentRevenue: 0, currentRevenueRooms: 0 })
  })

  it('タイプ別のAI予測稼働率は、販売停止があってもタイプの客室数で割る', async () => {
    const today = jstToday()
    const stay = new Date(today.getTime() + 75 * DAY_MS)
    const otherType = await prisma.roomType.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: 'ダブル', code: 'DBL', capacity: 2, count: 80 } })
    let rankId: string | null = null
    try {
      // 20室のツインを10室停止。販売構成の実績が無いときの構成比は 20/100。
      // ホテル全体の予測30%なら配分は 100室×30%×20% = 6室で、客室数20室に対して30%。
      await prisma.roomClosure.create({
        data: { tenantId: TENANT, hotelId: HOTEL, roomTypeId, startDate: stay, endDate: stay, rooms: 10, kind: 'OUT_OF_ORDER' },
      })
      const rank = await prisma.priceRank.create({ data: { tenantId: TENANT, hotelId: HOTEL, rank: 1, label: 'R01', price1P: 10_000, price2P: 15_000 } })
      rankId = rank.id
      await prisma.aiPriceRecommendation.create({
        data: { tenantId: TENANT, hotelId: HOTEL, date: stay, predictedOccupancy: 0.3, predictedAdr: 11_000, recommendedRank: 1, recommendedPrice: 10_000 },
      })
      const res = await request(app)
        .get('/api/v1/pricing/calendar')
        .query({ hotelId: HOTEL, year: stay.getUTCFullYear(), month: stay.getUTCMonth() + 1, roomTypeId })
        .set('Authorization', `Bearer ${tokens.manager}`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const day = res.body.data.calendar.find((d: { date: string }) => d.date === iso(stay))
      expect(day).toMatchObject({ availableRooms: 10, predictedOccupancy: 0.3, expectedRevenue: 66_000 })
    } finally {
      if (rankId) await prisma.priceRank.deleteMany({ where: { id: rankId } })
      await prisma.roomType.deleteMany({ where: { id: otherType.id } })
    }
  })

  it('年度累計はホテルの起算月から数える', async () => {
    await prisma.hotel.update({ where: { id: HOTEL }, data: { fiscalYearStartMonth: 1 } })
    const res = await request(app)
      .get('/api/v1/dashboard/kpi')
      .query({ hotelId: HOTEL, year: 2026, month: 11 })
      .set('Authorization', `Bearer ${tokens.manager}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.comparison.fiscalYearLabel).toBe('2026年度（1月〜11月）')
    // 当月の稼働率は販売可能室数の合計（80 + 95 + 100）で割る
    expect(res.body.data.summary.occupancyRate).toBe(Math.round((180 / 275) * 1000) / 1000)

    const put = (body: Record<string, unknown>) =>
      request(app).put(`/api/v1/settings/hotel/${HOTEL}`).set('Authorization', `Bearer ${tokens.admin}`).send(body)
    expect((await put({ fiscalYearStartMonth: 13 })).status).toBe(400)
    const ok = await put({ fiscalYearStartMonth: 4, revenueBasis: 'ROOM_NET', compCountsAsSold: false })
    expect(ok.status, JSON.stringify(ok.body)).toBe(200)
    expect(await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL } })).toMatchObject({
      fiscalYearStartMonth: 4,
      revenueBasis: 'ROOM_NET',
      compCountsAsSold: false,
    })
  })
})
