import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { todayJst } from '../lib/date.js'

// 部屋タイプ別の日次実績（DailyRoomData）の取り込み（R-4-4）の統合テスト。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス itdr）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'itdr'
const TENANT_A = `${PREFIX}-tenant-a`
const TENANT_B = `${PREFIX}-tenant-b`
const HOTEL_A = `${PREFIX}-hotel-a`
const HOTEL_B = `${PREFIX}-hotel-b`
const PASSWORD = 'Test1234'
const EMAILS = {
  admin: `${PREFIX}-admin@example.com`,
  manager: `${PREFIX}-manager@example.com`,
  operator: `${PREFIX}-operator@example.com`,
  otherManager: `${PREFIX}-manager-b@example.com`,
}

const ROWS = [
  { date: '2026-08-01', roomTypeCode: 'STD', priceRank: 12, price1P: 20_000, soldRooms: 30, revenue: 600_000 },
  { date: '2026-08-01', roomTypeCode: 'TWIN', price2P: 36_000, soldRooms: 20, revenue: 300_000 },
]

describeIntegration('部屋タイプ別の日次実績の取り込み（R-4-4）', () => {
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
    request(app).post('/api/v1/imports/daily-room-data').set('Authorization', `Bearer ${token}`).send(body)

  const roomRowsInDb = () =>
    prisma.dailyRoomData.findMany({
      where: { tenantId: TENANT_A, dailyData: { hotelId: HOTEL_A } },
      include: { dailyData: true, roomType: true },
      orderBy: [{ dailyData: { date: 'asc' } }, { roomType: { sortOrder: 'asc' } }],
    })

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
    await prisma.roomType.createMany({
      data: [
        { tenantId: TENANT_A, hotelId: HOTEL_A, name: 'スタンダード', code: 'STD', capacity: 1, count: 60, sortOrder: 1 },
        { tenantId: TENANT_A, hotelId: HOTEL_A, name: 'ツイン', code: 'TWIN', capacity: 2, count: 40, sortOrder: 2 },
        { tenantId: TENANT_A, hotelId: HOTEL_A, name: '旧館', code: 'OLD', capacity: 2, count: 20, sortOrder: 3, isActive: false },
        { tenantId: TENANT_B, hotelId: HOTEL_B, name: '他テナント', code: 'STD', capacity: 1, count: 60, sortOrder: 1 },
      ],
    })
    await prisma.user.createMany({
      data: [
        { email: EMAILS.admin, password, name: 'a', role: 'ADMIN', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.manager, password, name: 'm', role: 'MANAGER', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.operator, password, name: 'o', role: 'OPERATOR', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.otherManager, password, name: 'b', role: 'MANAGER', tenantId: TENANT_B, hotelId: HOTEL_B },
      ],
    })
    for (const [key, email] of Object.entries(EMAILS)) {
      const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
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
    expect(res.body.data).toMatchObject({ dryRun: true, total: 2, roomTypes: 2, created: 2, updated: 0 })
    expect(await roomRowsInDb()).toHaveLength(0)
  })

  it('dryRun の綴り違いや行の知らない項目を黙って無視しない', async () => {
    const outer = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-10', roomTypeCode: 'STD', soldRooms: 1, revenue: 20_000 }],
      dryrun: true,
    })
    expect(outer.status, JSON.stringify(outer.body)).toBe(400)

    const row = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-10', roomTypeCode: 'STD', soldRooms: 1, revenue: 20_000, roomType: 'STD' }],
    })
    expect(row.status, JSON.stringify(row.body)).toBe(400)
    expect(await prisma.dailyData.count({ where: { hotelId: HOTEL_A, date: new Date('2026-08-10T00:00:00Z') } })).toBe(0)
  })

  it('取り込むと親の日次実績を実績値なしで作り、部屋タイプ別の値を保存する', async () => {
    const first = await post(tokens.manager, { hotelId: HOTEL_A, rows: ROWS })
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.data).toMatchObject({ created: 2, updated: 0, startDate: '2026-08-01', endDate: '2026-08-01' })

    const second = await post(tokens.manager, { hotelId: HOTEL_A, rows: ROWS })
    expect(second.body.data).toMatchObject({ created: 0, updated: 2 })

    const parent = await prisma.dailyData.findUniqueOrThrow({
      where: { hotelId_date: { hotelId: HOTEL_A, date: new Date('2026-08-01T00:00:00Z') } },
    })
    expect(parent).toMatchObject({ soldRooms: null, totalRevenue: null, guests: null })

    // 外部キー用の親行だけでは、日別パフォーマンスを実績日として扱わない
    const performance = await request(app)
      .get(`/api/v1/analysis/daily-performance?hotelId=${HOTEL_A}&year=2026&month=8`)
      .set('Authorization', `Bearer ${tokens.manager}`)
    expect(performance.status, JSON.stringify(performance.body)).toBe(200)
    const performanceDay = performance.body.data.days.find((day: { date: string }) => day.date === '2026-08-01')
    expect(performanceDay?.actual).toBeNull()

    // ブッキングカーブでも、外部キー用の親行だけを結果として扱わない
    const curve = await request(app)
      .get(`/api/v1/daily/booking-curve?hotelId=${HOTEL_A}&date=2026-08-01`)
      .set('Authorization', `Bearer ${tokens.manager}`)
    expect(curve.status, JSON.stringify(curve.body)).toBe(200)
    expect(curve.body.data.actual).toBeNull()

    const saved = await roomRowsInDb()
    expect(saved).toHaveLength(2)
    expect(saved[0]).toMatchObject({ priceRank: 12, price1P: 20_000, soldRooms: 30, revenue: 600_000 })
    expect(saved[0].roomType.code).toBe('STD')
    expect(saved[1]).toMatchObject({ price2P: 36_000, soldRooms: 20, revenue: 300_000 })
    expect(saved[1].roomType.code).toBe('TWIN')
  })

  it('料金カレンダーでは外部キー用の親行を実績とみなさず予約明細を使う', async () => {
    const today = todayJst()
    const dateKey = today.toISOString().slice(0, 10)
    const roomType = await prisma.roomType.findFirstOrThrow({ where: { hotelId: HOTEL_B, code: 'STD' } })
    const dailyData = await prisma.dailyData.create({ data: { tenantId: TENANT_B, hotelId: HOTEL_B, date: today } })
    await prisma.dailyRoomData.create({
      data: { tenantId: TENANT_B, dailyDataId: dailyData.id, roomTypeId: roomType.id, priceRank: 5 },
    })
    await prisma.reservation.create({
      data: { tenantId: TENANT_B, hotelId: HOTEL_B, bookedDate: today, checkInDate: today, nights: 1, rooms: 10, revenue: 100_000, roomTypeId: roomType.id },
    })
    await prisma.bookingCurveData.create({
      data: { tenantId: TENANT_B, hotelId: HOTEL_B, stayDate: today, daysBefore: 0, roomsBooked: 10 },
    })

    const res = await request(app)
      .get(`/api/v1/pricing/calendar?hotelId=${HOTEL_B}&year=${today.getUTCFullYear()}&month=${today.getUTCMonth() + 1}`)
      .set('Authorization', `Bearer ${tokens.otherManager}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const day = res.body.data.calendar.find((d: { date: string }) => d.date === dateKey)
    expect(day).toMatchObject({ onHandRooms: 10, onHandAdr: 10_000, currentRevenue: 100_000 })

    const typeRes = await request(app)
      .get(`/api/v1/pricing/calendar?hotelId=${HOTEL_B}&year=${today.getUTCFullYear()}&month=${today.getUTCMonth() + 1}&roomTypeId=${roomType.id}`)
      .set('Authorization', `Bearer ${tokens.otherManager}`)
    expect(typeRes.status, JSON.stringify(typeRes.body)).toBe(200)
    const typeDay = typeRes.body.data.calendar.find((d: { date: string }) => d.date === dateKey)
    expect(typeDay).toMatchObject({ onHandRooms: 10, onHandAdr: 10_000, currentRevenue: 100_000 })
  })

  it('送らなかった任意項目は既存の値を残し、null を送ると消す', async () => {
    const preserve = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-01', roomTypeCode: 'std', soldRooms: 31 }],
    })
    expect(preserve.status, JSON.stringify(preserve.body)).toBe(200)

    let std = (await roomRowsInDb()).find((row) => row.roomType.code === 'STD')
    expect(std).toMatchObject({ priceRank: 12, price1P: 20_000, soldRooms: 31, revenue: 600_000 })

    const clear = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-01', roomTypeCode: 'STD', priceRank: null, soldRooms: 31 }],
    })
    expect(clear.status, JSON.stringify(clear.body)).toBe(200)
    std = (await roomRowsInDb()).find((row) => row.roomType.code === 'STD')
    expect(std).toMatchObject({ priceRank: null, price1P: 20_000 })

    const rateOnlyCorrection = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-01', roomTypeCode: 'STD', priceRank: 13 }],
    })
    expect(rateOnlyCorrection.status, JSON.stringify(rateOnlyCorrection.body)).toBe(200)
    std = (await roomRowsInDb()).find((row) => row.roomType.code === 'STD')
    expect(std).toMatchObject({ priceRank: 13, soldRooms: 31, revenue: 600_000 })

    const clearOutcomes = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-01', roomTypeCode: 'STD', soldRooms: null, revenue: null }],
    })
    expect(clearOutcomes.status).toBe(400)
    expect(clearOutcomes.body.errors).toEqual(
      expect.arrayContaining([{ field: 'rows.0.soldRooms', message: '販売室数・室料売上のどちらかは入力してください' }])
    )
  })

  it('保存済みの値と合わせると矛盾する修正は止める', async () => {
    const first = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-05', roomTypeCode: 'STD', soldRooms: 10, revenue: 100_000 }],
    })
    expect(first.status, JSON.stringify(first.body)).toBe(200)

    const contradictory = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-05', roomTypeCode: 'STD', soldRooms: 0 }],
    })
    expect(contradictory.status).toBe(400)
    expect(contradictory.body.errors).toEqual(
      expect.arrayContaining([{ field: 'rows.0.revenue', message: '販売室数が0なのに室料売上があります' }])
    )
    let row = await prisma.dailyRoomData.findFirstOrThrow({
      where: { tenantId: TENANT_A, roomType: { code: 'STD' }, dailyData: { hotelId: HOTEL_A, date: new Date('2026-08-05T00:00:00Z') } },
    })
    expect(row).toMatchObject({ soldRooms: 10, revenue: 100_000 })

    const consistent = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-05', roomTypeCode: 'STD', soldRooms: 0, revenue: 0 }],
    })
    expect(consistent.status, JSON.stringify(consistent.body)).toBe(200)
    row = await prisma.dailyRoomData.findFirstOrThrow({
      where: { tenantId: TENANT_A, roomType: { code: 'STD' }, dailyData: { hotelId: HOTEL_A, date: new Date('2026-08-05T00:00:00Z') } },
    })
    expect(row).toMatchObject({ soldRooms: 0, revenue: 0 })
  })

  it('未来の日付は実績として取り込まない', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2099-01-01', roomTypeCode: 'STD', soldRooms: 10 }],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'rows.0.date' })]))
    expect(await prisma.dailyData.count({ where: { hotelId: HOTEL_A, date: new Date('2099-01-01T00:00:00Z') } })).toBe(0)
  })

  it('不正な行を含むファイルは1行も書き込まず、行番号つきのエラーを返す', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-02', roomTypeCode: 'STD', soldRooms: 30 },
        { date: '2026-08-02', roomTypeCode: 'std', soldRooms: 10 },
        { date: '2026-08-02', roomTypeCode: 'UNKNOWN', soldRooms: 1 },
        { date: '2026-08-02', roomTypeCode: 'TWIN', soldRooms: 41 },
        { date: '2026-08-02', roomTypeCode: 'TWIN', soldRooms: 0, revenue: 1 },
      ],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'rows.1.roomTypeCode', message: '日付 2026-08-02・部屋タイプ std が 1 行目と重複しています' },
        { field: 'rows.2.roomTypeCode', message: '部屋タイプのコード UNKNOWN は登録されていません' },
        { field: 'rows.3.soldRooms', message: '販売室数 41 が部屋タイプ TWIN の室数 40 を超えています' },
        { field: 'rows.4.revenue', message: '販売室数が0なのに室料売上があります' },
      ])
    )
    expect(await prisma.dailyData.count({ where: { hotelId: HOTEL_A, date: new Date('2026-08-02T00:00:00Z') } })).toBe(0)
  })

  it('料金だけの新規行は作らない', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-06', roomTypeCode: 'TWIN', priceRank: 5 }],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual(
      expect.arrayContaining([{ field: 'rows.0.soldRooms', message: '販売室数・室料売上のどちらかは入力してください' }])
    )
    expect(await prisma.dailyData.count({ where: { hotelId: HOTEL_A, date: new Date('2026-08-06T00:00:00Z') } })).toBe(0)
  })

  it('日付ごとの販売室数の合計がホテルの客室数を超える行は止める', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-03', roomTypeCode: 'STD', soldRooms: 60 },
        { date: '2026-08-03', roomTypeCode: 'TWIN', soldRooms: 41 },
      ],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'rows.1.soldRooms', message: '販売室数 41 が部屋タイプ TWIN の室数 40 を超えています' },
        { field: 'rows.0.soldRooms', message: '日付 2026-08-03 の販売室数の合計 101 がホテルの客室数 100 を超えています' },
      ])
    )
  })

  it('販売停止を引いた販売可能室数を超える部屋タイプ別実績は止める', async () => {
    const std = await prisma.roomType.findFirstOrThrow({ where: { hotelId: HOTEL_A, code: 'STD' } })
    await prisma.roomClosure.createMany({
      data: [
        {
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
          roomTypeId: std.id,
          startDate: new Date('2026-08-09T00:00:00Z'),
          endDate: new Date('2026-08-09T00:00:00Z'),
          rooms: 20,
        },
        {
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
          startDate: new Date('2026-08-10T00:00:00Z'),
          endDate: new Date('2026-08-10T00:00:00Z'),
          rooms: 10,
        },
      ],
    })

    const typeRes = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-09', roomTypeCode: 'STD', soldRooms: 45 }],
    })
    expect(typeRes.status, JSON.stringify(typeRes.body)).toBe(400)
    expect(typeRes.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'rows.0.soldRooms', message: '販売室数 45 が部屋タイプ STD の販売可能室数 40 を超えています' },
      ])
    )

    const totalRes = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-10', roomTypeCode: 'STD', soldRooms: 60 },
        { date: '2026-08-10', roomTypeCode: 'TWIN', soldRooms: 40 },
      ],
    })
    expect(totalRes.status, JSON.stringify(totalRes.body)).toBe(400)
    expect(totalRes.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'rows.0.soldRooms', message: '日付 2026-08-10 の販売室数の合計 100 が販売可能室数 90 を超えています' },
      ])
    )
    expect(await prisma.dailyData.count({
      where: { hotelId: HOTEL_A, date: { in: [new Date('2026-08-09T00:00:00Z'), new Date('2026-08-10T00:00:00Z')] } },
    })).toBe(0)
  })

  it('親の日次実績に保存された販売可能室数も部屋タイプ別実績の上限にする', async () => {
    await prisma.dailyData.create({
      data: { tenantId: TENANT_A, hotelId: HOTEL_A, date: new Date('2026-08-11T00:00:00Z'), availableRooms: 40 },
    })
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-11', roomTypeCode: 'STD', soldRooms: 30 },
        { date: '2026-08-11', roomTypeCode: 'TWIN', soldRooms: 20 },
      ],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'rows.0.soldRooms', message: '日付 2026-08-11 の販売室数の合計 50 が販売可能室数 40 を超えています' },
      ])
    )
    expect(await prisma.dailyRoomData.count({
      where: { tenantId: TENANT_A, dailyData: { hotelId: HOTEL_A, date: new Date('2026-08-11T00:00:00Z') } },
    })).toBe(0)
  })

  it('別々の取り込みでも、保存済みを含めた日付の合計が客室数を超えると止める', async () => {
    const first = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-07', roomTypeCode: 'STD', soldRooms: 60 },
        { date: '2026-08-07', roomTypeCode: 'TWIN', soldRooms: 40 },
      ],
    })
    expect(first.status, JSON.stringify(first.body)).toBe(200)

    const second = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-07', roomTypeCode: 'OLD', soldRooms: 20 }],
    })
    expect(second.status).toBe(400)
    expect(second.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'rows.0.soldRooms', message: '日付 2026-08-07 の販売室数の合計 120 がホテルの客室数 100 を超えています' },
      ])
    )
    expect(
      await prisma.dailyRoomData.count({
        where: { tenantId: TENANT_A, roomType: { code: 'OLD' }, dailyData: { hotelId: HOTEL_A, date: new Date('2026-08-07T00:00:00Z') } },
      })
    ).toBe(0)
  })

  it('同時取り込みでも日付の販売室数の合計が客室数を超えない', async () => {
    const date = new Date('2026-08-08T00:00:00Z')
    const std = await prisma.roomType.findFirstOrThrow({ where: { hotelId: HOTEL_A, code: 'STD' } })
    const twin = await prisma.roomType.findFirstOrThrow({ where: { hotelId: HOTEL_A, code: 'TWIN' } })
    const old = await prisma.roomType.findFirstOrThrow({ where: { hotelId: HOTEL_A, code: 'OLD' } })
    const dailyData = await prisma.dailyData.create({ data: { tenantId: TENANT_A, hotelId: HOTEL_A, date } })
    const lockedRow = await prisma.dailyRoomData.create({
      data: { tenantId: TENANT_A, dailyDataId: dailyData.id, roomTypeId: std.id, soldRooms: 1, revenue: 20_000 },
    })
    await prisma.dailyRoomData.create({
      data: { tenantId: TENANT_A, dailyDataId: dailyData.id, roomTypeId: old.id, soldRooms: 1, revenue: 20_000 },
    })

    // 1件目の更新が既存行のロックで待っている間に2件目を検証させる。
    // 検証と書き込みが分かれていると、両方が「合計は100以内」を見て通り、最後は101になる
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      const locked = await tx.$executeRaw`
        UPDATE "DailyRoomData" SET "soldRooms" = "soldRooms"
        WHERE "id" = ${lockedRow.id}
      `
      if (locked !== 1) throw new Error(`行ロックの対象が ${locked} 件でした`)
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])

    try {
      const first = post(tokens.manager, {
        hotelId: HOTEL_A,
        rows: [{ date: '2026-08-08', roomTypeCode: 'STD', soldRooms: 60, revenue: 1_200_000 }],
      }).then((res) => res)
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ count: number }>>`
          SELECT COUNT(*)::int AS count FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND state = 'active' AND query LIKE '%DailyRoomData%'
        `
        if ((waiting[0]?.count ?? 0) > 0) break
        if (attempt === 99) throw new Error('1件目の取り込みが行ロックを待ちませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const second = post(tokens.manager, {
        hotelId: HOTEL_A,
        rows: [{ date: '2026-08-08', roomTypeCode: 'TWIN', soldRooms: 40, revenue: 800_000 }],
      }).then((res) => res)
      await new Promise((resolve) => setTimeout(resolve, 200))
      releaseLock()

      const [firstRes, secondRes] = await Promise.all([first, second])
      await lockTx
      expect([firstRes.status, secondRes.status].sort()).toEqual([200, 400])
      const saved = await prisma.dailyRoomData.findMany({
        where: { tenantId: TENANT_A, roomTypeId: { in: [std.id, twin.id, old.id] }, dailyData: { hotelId: HOTEL_A, date } },
      })
      expect(saved.reduce((sum, row) => sum + (row.soldRooms ?? 0), 0)).toBeLessThanOrEqual(100)
    } finally {
      releaseLock()
    }
  })

  it('部屋タイプ室数の更新と取り込みを直列化する', async () => {
    const date = '2026-08-23'
    const roomType = await prisma.roomType.findFirstOrThrow({ where: { hotelId: HOTEL_A, code: 'STD' } })

    // 室数60→15の変更がコミットされる前に取り込みが入る。更新側のロックを見ないと、
    // 古い60室で検証した20室が保存され、コミット後はタイプ室数15室を超える
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-type-create'), hashtext(${HOTEL_A}))`
      await tx.roomType.update({ where: { id: roomType.id }, data: { count: 15 } })
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])

    try {
      const importing = post(tokens.manager, {
        hotelId: HOTEL_A,
        rows: [{ date, roomTypeCode: 'STD', soldRooms: 20, revenue: 400_000 }],
      }).then((res) => res)
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
          SELECT granted
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND classid = hashtext('room-type-create')
            AND objid = hashtext(${HOTEL_A})
            AND NOT granted
        `
        if (waiting.length > 0) break
        if (attempt === 99) throw new Error('取り込みが部屋タイプのロックを待ちませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      releaseLock()
      const res = await importing
      await lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(res.body.errors).toEqual(
        expect.arrayContaining([
          { field: 'rows.0.soldRooms', message: '販売室数 20 が部屋タイプ STD の室数 15 を超えています' },
        ])
      )
      expect(
        await prisma.dailyRoomData.count({
          where: { tenantId: TENANT_A, roomTypeId: roomType.id, dailyData: { hotelId: HOTEL_A, date: new Date(`${date}T00:00:00Z`) } },
        })
      ).toBe(0)
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
      await prisma.roomType.update({ where: { id: roomType.id }, data: { count: 60 } })
    }
  })

  it('現在は無効な部屋タイプでも、登録済みなら過去の実績を取り込める', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2025-08-01', roomTypeCode: 'OLD', soldRooms: 10, revenue: 100_000 }],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const row = await prisma.dailyRoomData.findFirstOrThrow({
      where: { tenantId: TENANT_A, roomType: { code: 'OLD' }, dailyData: { hotelId: HOTEL_A, date: new Date('2025-08-01T00:00:00Z') } },
    })
    expect(row).toMatchObject({ soldRooms: 10, revenue: 100_000 })
  })

  it('連携キーの受け口では hotelId を省いて取り込め、監査ログには鍵が残る', async () => {
    const issued = await request(app)
      .post('/api/v1/settings/integration-keys')
      .set('Authorization', `Bearer ${tokens.admin}`)
      .send({ hotelId: HOTEL_A, name: '取得PC' })
    expect(issued.status, JSON.stringify(issued.body)).toBe(201)
    const key = issued.body.data.key as string
    const keyId = issued.body.data.id as string

    const res = await request(app)
      .post('/api/v1/integrations/imports/daily-room-data')
      .set('Authorization', `Bearer ${key}`)
      .send({ rows: [{ date: '2026-08-04', roomTypeCode: 'STD', priceRank: 8, soldRooms: 20 }] })
    expect(res.status, JSON.stringify(res.body)).toBe(200)

    const row = await prisma.dailyRoomData.findFirstOrThrow({
      where: { tenantId: TENANT_A, roomType: { code: 'STD' }, dailyData: { hotelId: HOTEL_A, date: new Date('2026-08-04T00:00:00Z') } },
    })
    expect(row).toMatchObject({ priceRank: 8, soldRooms: 20 })

    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { tenantId: TENANT_A, entity: 'DailyRoomData', entityId: HOTEL_A },
      orderBy: { createdAt: 'desc' },
    })
    expect(audit.userId).toBeNull()
    expect(audit.newValue).toMatchObject({ import: 'daily-room-data', via: 'integration-key', integrationKeyId: keyId })

    const run = await prisma.integrationRun.findFirstOrThrow({
      where: { tenantId: TENANT_A, hotelId: HOTEL_A, kind: 'daily-room-data' },
      orderBy: { createdAt: 'desc' },
    })
    expect(run).toMatchObject({ status: 'SUCCEEDED', rowCount: 1, httpStatus: 200 })
  })
})
