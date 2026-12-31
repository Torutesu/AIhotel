import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// 在庫表（F-DASH-08）の統合テスト。予約明細・部屋タイプ・販売停止・団体の登録から残室・増減・wash を作る。
// DATABASE_URL が無ければスキップする。データはプレフィクス invtest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'invtest'
const PASSWORD = 'Test123456'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`
const OTHER_TENANT = `${PREFIX}-other`
const OTHER_HOTEL = `${PREFIX}-other-hotel`
const OPERATOR = `${PREFIX}-operator@example.com`

const DAY_MS = 86_400_000
const iso = (d: Date) => d.toISOString().slice(0, 10)
function jstToday() {
  const now = new Date(Date.now() + 9 * 3_600_000)
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()))
}

describeIntegration('在庫表', () => {
  let app: Express
  let prisma: PrismaClient
  let token = ''
  const today = jstToday()
  const day = (n: number) => new Date(today.getTime() + n * DAY_MS)

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({ where: { OR: [{ tenantId: { startsWith: PREFIX } }, { userId: { in: users.map((u) => u.id) } }] } })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()
    await prisma.tenant.createMany({ data: [
      { id: TENANT, code: TENANT, name: 'テナント' },
      { id: OTHER_TENANT, code: OTHER_TENANT, name: '他テナント' },
    ] })
    await prisma.hotel.createMany({ data: [
      { id: HOTEL, tenantId: TENANT, name: 'ホテル', totalRooms: 50 },
      { id: OTHER_HOTEL, tenantId: OTHER_TENANT, name: '他ホテル', totalRooms: 50 },
    ] })
    const twn = await prisma.roomType.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: 'ツイン', code: 'TWN', capacity: 2, count: 30 } })
    await prisma.roomType.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: 'スイート', code: 'STE', capacity: 2, count: 20 } })
    await prisma.roomClosure.create({ data: { tenantId: TENANT, hotelId: HOTEL, roomTypeId: twn.id, kind: 'OUT_OF_ORDER', startDate: day(1), endDate: day(1), rooms: 2 } })
    const base = { tenantId: TENANT, hotelId: HOTEL, nights: 1, revenue: 20000, guests: 2 }
    await prisma.reservation.createMany({ data: [
      { ...base, reservationCode: 'R1', individualConfirmed: true, bookedDate: day(-20), checkInDate: day(1), rooms: 3, roomTypeId: twn.id, roomTypeCode: 'TWN', channel: '楽天トラベル' },
      { ...base, reservationCode: 'R2', individualConfirmed: true, bookedDate: day(-2), checkInDate: day(1), rooms: 2, roomTypeId: twn.id, roomTypeCode: 'TWN' },
      { ...base, reservationCode: 'G1', bookedDate: day(-30), checkInDate: day(1), rooms: 10, roomTypeId: twn.id, segment: 'GROUP', groupType: 'AGT団体', groupCode: 'GRP1' },
      // 過去の団体（AGT団体の wash 率の材料）: 30日前時点の 20室のうち 5室を取消
      { ...base, reservationCode: 'H1', bookedDate: day(-120), checkInDate: day(-40), rooms: 15, segment: 'GROUP', groupType: 'AGT団体' },
      { ...base, reservationCode: 'H2', bookedDate: day(-120), checkInDate: day(-40), rooms: 5, segment: 'GROUP', groupType: 'AGT団体', cancelledDate: day(-45) },
    ] })
    await prisma.groupBooking.create({ data: { tenantId: TENANT, hotelId: HOTEL, code: 'GRP1', name: '団体', groupType: 'AGT団体', stayStartDate: day(1), stayEndDate: day(2), rooms: 10, washRate: 0.3 } })
    await prisma.user.create({ data: { email: OPERATOR, password: await bcrypt.hash(PASSWORD, 10), name: 'オペレーター', role: 'OPERATOR', tenantId: TENANT } })
    const res = await request(app).post('/api/v1/auth/login').send({ email: OPERATOR, password: PASSWORD })
    token = res.body.data.tokens.accessToken
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('存在しない開始日は400にする', async () => {
    const res = await request(app)
      .get('/api/v1/dashboard/inventory')
      .query({ hotelId: HOTEL, start: '2026-02-30', days: 3 })
      .set('Authorization', `Bearer ${token}`)
    expect(res.status).toBe(400)
  })

  it('タイプ別の残室・増減・故障部屋・団体の wash（団体の登録の率を優先）', async () => {
    const res = await request(app)
      .get('/api/v1/dashboard/inventory')
      .query({ hotelId: HOTEL, start: iso(day(1)), days: 3, compareDays: 7 })
      .set('Authorization', `Bearer ${token}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const data = res.body.data
    expect(data.hasReservations).toBe(true)
    expect(data.roomTypes.map((t: { code: string }) => t.code)).toEqual(['STE', 'TWN'])
    expect(data.washRates['AGT団体']).toBe(0.25)
    const [d1] = data.rows
    const twn = d1.types.find((t: { id: string }) => t.id === data.roomTypes[1].id)
    expect(twn).toMatchObject({ remaining: 30 - 2 - 15, diff: -2, outOfOrder: 2 })
    expect(d1.totalRemaining).toBe(50 - 2 - 15)
    expect(d1.individualBooked).toBe(5)
    expect(d1.group).toEqual({ booked: 10, wash: 3, expected: 7 })
    expect(d1.sellable).toBe(d1.totalRemaining + 3)
    expect(data.groupTypes).toEqual(['AGT団体'])
    expect(data.rows[1].segments['AGT団体']).toEqual({ booked: 0, wash: 0, expected: 0 })
  })

  it('部屋タイプ別の日次実績が無い月は予約明細から部屋タイプ別を出し、区分ごとの月の積み上がりも出す', async () => {
    const target = day(1)
    const q = { hotelId: HOTEL, year: target.getUTCFullYear(), month: target.getUTCMonth() + 1 }
    const types = await request(app).get('/api/v1/analysis/room-types').query(q).set('Authorization', `Bearer ${token}`)
    expect(types.status, JSON.stringify(types.body)).toBe(200)
    expect(types.body.data.source).toBe('reservations')
    expect(types.body.data.roomTypes.find((t: { code: string }) => t.code === 'TWN')).toMatchObject({ soldRooms: 15 })

    const curves = await request(app).get('/api/v1/analysis/segment-curves').query({ ...q, by: 'roomType' }).set('Authorization', `Bearer ${token}`)
    expect(curves.status, JSON.stringify(curves.body)).toBe(200)
    const twn = curves.body.data.segments.find((s: { key: string }) => s.key === types.body.data.roomTypes.find((t: { code: string }) => t.code === 'TWN').roomTypeId)
    expect(twn.roomNights).toBe(15)
    // 明日を含む月はまだ終わっていないので、結果（0日前）は出さない。過ぎた時点は予約済みの室数を出す
    expect(twn.curve.at(-1)).toMatchObject({ lead: 0, rooms: null })
    expect(twn.curve[0]).toMatchObject({ lead: 360, rooms: 0 })

    // チャネル別の日次実績も無いので、チャネル別は予約明細から
    const channels = await request(app).get('/api/v1/analysis/channels').query(q).set('Authorization', `Bearer ${token}`)
    expect(channels.status, JSON.stringify(channels.body)).toBe(200)
    expect(channels.body.data.source).toBe('reservations')
    expect(channels.body.data.channels.find((c: { channel: string }) => c.channel === '楽天トラベル')).toMatchObject({ roomsSold: 3, revenue: 20000 })
  })

  it('予約明細から出す月でも、前年の日次実績があれば前年比に使う', async () => {
    const target = day(1)
    const year = target.getUTCFullYear()
    const month = target.getUTCMonth() + 1
    const twn = await prisma.roomType.findFirstOrThrow({ where: { hotelId: HOTEL, code: 'TWN' } })
    const previous = await prisma.dailyData.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        date: new Date(Date.UTC(year - 1, month - 1, 5)),
        soldRooms: 20,
        totalRevenue: 400_000,
      },
    })
    await prisma.dailyRoomData.create({
      data: { tenantId: TENANT, dailyDataId: previous.id, roomTypeId: twn.id, soldRooms: 12, revenue: 240_000 },
    })

    const res = await request(app)
      .get('/api/v1/analysis/room-types')
      .query({ hotelId: HOTEL, year, month })
      .set('Authorization', `Bearer ${token}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.source).toBe('reservations')
    expect(res.body.data.roomTypes.find((t: { code: string }) => t.code === 'TWN')).toMatchObject({
      lastYearSoldRooms: 12,
      lastYearRevenue: 240_000,
    })
  })

  it('価格カレンダーのタイプ別は、先の日の予約を予約明細から出す', async () => {
    const target = day(1)
    const types = await prisma.roomType.findMany({ where: { hotelId: HOTEL }, select: { id: true, code: true } })
    const twn = types.find((t) => t.code === 'TWN')!
    const res = await request(app)
      .get('/api/v1/pricing/calendar')
      .query({ hotelId: HOTEL, year: target.getUTCFullYear(), month: target.getUTCMonth() + 1, roomTypeId: twn.id })
      .set('Authorization', `Bearer ${token}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const d1 = res.body.data.calendar.find((d: { date: string }) => d.date === iso(target))
    expect(d1).toMatchObject({ onHandRooms: 15, currentOccupancy: 0.536, onHandAdr: 4000, currentRevenue: 60000, availableRooms: 28 }) // 故障2室を除く28室が分母。1件 20,000円 × 3件 ÷ 15室
  })

  it('セグメント別クロス分析と、その設定の保存（本人の分）', async () => {
    const res = await request(app)
      .get('/api/v1/analysis/segment-cross')
      .query({ hotelId: HOTEL, from: iso(day(1)), to: iso(day(1)), key: 'segment', scope: 'total', includeRoomType: 'true' })
      .set('Authorization', `Bearer ${token}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.rows.map((r: { key: string; roomType: string }) => `${r.key}/${r.roomType}`)).toEqual(['団体（AGT団体）/ツイン', '個人/ツイン'])
    expect(res.body.data.totalRoomNights).toBe(15)
    const bad = await request(app)
      .get('/api/v1/analysis/segment-cross')
      .query({ hotelId: HOTEL, from: iso(day(2)), to: iso(day(1)), key: 'channel' })
      .set('Authorization', `Bearer ${token}`)
    expect(bad.status).toBe(400)

    const empty = await request(app).get('/api/v1/preferences/analysis').query({ hotelId: HOTEL }).set('Authorization', `Bearer ${token}`)
    expect(empty.body.data.analysis).toBeNull()
    const item = { selection: '全体', showRooms: true, showGuests: true, showADR: true, showReservations: true, individualGroupTotal: 'individual' }
    const analysis = {
      dateFrom: iso(day(1)),
      dateTo: iso(day(10)),
      displayMode: 'graph',
      graphType: 'daily',
      channelAnalysis: { ...item, includeRoomType: true },
      regionAnalysis: item,
      groupAnalysis: item,
      cancelAnalysis: item,
      otherAnalysis: { ...item, otherKey: 'market' },
      reservationTypeView: 'group',
      includeBatch: false,
    }
    const saved = await request(app).put('/api/v1/preferences/analysis').set('Authorization', `Bearer ${token}`).send({ hotelId: HOTEL, analysis })
    expect(saved.status, JSON.stringify(saved.body)).toBe(200)
    const loaded = await request(app).get('/api/v1/preferences/analysis').query({ hotelId: HOTEL }).set('Authorization', `Bearer ${token}`)
    expect(loaded.body.data.analysis).toEqual(analysis)
  })

  it('伸び率の高いサイト: 予約日で直近と前の期間を比べ、チャネルごとに室泊数を出す', async () => {
    const get = (q: string) => request(app).get(`/api/v1/dashboard/channel-growth?${q}`).set('Authorization', `Bearer ${token}`)
    const week = await get(`hotelId=${HOTEL}`)
    expect(week.status).toBe(200)
    expect(week.body.data).toMatchObject({ days: 7, hasReservations: true, current: { to: iso(today) } })
    expect(week.body.data.channels).toEqual([expect.objectContaining({ name: '不明', roomNights: 2, previousRoomNights: 0, growthRate: null })])
    expect(week.body.data.top).toEqual([])
    const month = await get(`hotelId=${HOTEL}&days=31`)
    expect(month.body.data.channels.map((c: { name: string; roomNights: number }) => [c.name, c.roomNights])).toEqual([['不明', 12], ['楽天トラベル', 3]])
    expect((await get(`hotelId=${HOTEL}&days=0`)).status).toBe(400)
    expect((await get(`hotelId=${OTHER_HOTEL}`)).status).toBe(403)
  })

  it('他テナントのホテルは見られない', async () => {
    const res = await request(app)
      .get('/api/v1/dashboard/inventory')
      .query({ hotelId: OTHER_HOTEL, start: iso(day(1)) })
      .set('Authorization', `Bearer ${token}`)
    expect(res.status).toBe(403)
  })
})
