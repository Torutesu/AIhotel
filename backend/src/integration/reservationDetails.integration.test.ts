import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// 予約明細の項目（はいむるぶし導入計画 P1-1・4・5・6・8・11）と受け口の本文の上限（P0-5）の統合テスト。
// - 部屋タイプのコードは登録済みの部屋タイプに結びつく。登録の無いコードは結果で知らせる
// - 予約番号で更新（upsert）すると、送らなかった明細は残り、予約の推移は残りと合わせて作り直す
// - ハウスユースは予約の推移に数えない。COMP はホテルの設定で決める
// - 連携キーの受け口は 1MB を超える本文を受ける。人の取り込みも batch なら分けられるが、個々の本文は 1MB のまま
//
// DATABASE_URL が無ければスキップする。データはプレフィクス rdtest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'rdtest'
const PASSWORD = 'Test123456'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`
const HOTEL_NO_COMP = `${PREFIX}-hotel-nocomp`
const HOTEL_BATCH = `${PREFIX}-hotel-batch`
const HOTEL_BATCH_EMPTY = `${PREFIX}-hotel-batch-empty`
const HOTEL_BATCH_ZERO = `${PREFIX}-hotel-batch-zero`
const HOTEL_BATCH_HUMAN = `${PREFIX}-hotel-batch-human`
const ADMIN = `${PREFIX}-admin@example.com`

describeIntegration('予約明細の項目と予約番号での更新', () => {
  let app: Express
  let prisma: PrismaClient
  let token = ''

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: { startsWith: PREFIX } }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
  }

  const importReservations = (body: Record<string, unknown>, hotelId = HOTEL) =>
    request(app).post('/api/v1/imports/reservations').set('Authorization', `Bearer ${token}`).send({ hotelId, ...body })

  const curveAt = async (hotelId: string, stayDate: string, daysBefore: number) =>
    (
      await prisma.bookingCurveData.findUnique({
        where: { hotelId_stayDate_daysBefore: { hotelId, stayDate: new Date(`${stayDate}T00:00:00Z`), daysBefore } },
      })
    )?.roomsBooked

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: 'テナント' } })
    await prisma.hotel.createMany({
      data: [
        { id: HOTEL, tenantId: TENANT, name: 'ホテル', totalRooms: 50 },
        { id: HOTEL_NO_COMP, tenantId: TENANT, name: 'COMPを数えないホテル', totalRooms: 50, compCountsAsSold: false },
        { id: HOTEL_BATCH, tenantId: TENANT, name: '分割取り込みホテル', totalRooms: 1 },
        { id: HOTEL_BATCH_EMPTY, tenantId: TENANT, name: '分割取り込みの空範囲ホテル', totalRooms: 10 },
        { id: HOTEL_BATCH_ZERO, tenantId: TENANT, name: '分割取り込みの0件ホテル', totalRooms: 10 },
        { id: HOTEL_BATCH_HUMAN, tenantId: TENANT, name: '手動分割取り込みホテル', totalRooms: 10 },
      ],
    })
    await prisma.roomType.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: 'スタンダード', code: 'STD', capacity: 2, count: 30 } })
    await prisma.user.create({
      data: { email: ADMIN, password: await bcrypt.hash(PASSWORD, 10), name: '管理者', role: 'ADMIN', tenantId: TENANT },
    })
    const res = await request(app).post('/api/v1/auth/login').send({ email: ADMIN, password: PASSWORD })
    token = res.body.data.tokens.accessToken
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('行の知らない項目（取消日の綴り違い）を黙って捨てない', async () => {
    const res = await importReservations({
      stayFrom: '2026-11-01',
      stayTo: '2026-11-30',
      rows: [{ reservationCode: 'TYPO', bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 1, rooms: 1, canceledDate: '2026-10-20' }],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(400)
    expect(await prisma.reservation.findFirst({ where: { hotelId: HOTEL, reservationCode: 'TYPO' } })).toBeNull()
  })

  it('新しい項目を保存し、部屋タイプのコードを結びつける。ハウスユースは推移に数えない', async () => {
    const res = await importReservations({
      stayFrom: '2026-11-01',
      stayTo: '2026-11-30',
      rows: [
        { reservationCode: 'R1', bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 1, rooms: 2, roomTypeCode: 'std', market: 'FIT', source: 'OTA' },
        { reservationCode: 'R2', bookedDate: '2026-10-05', checkInDate: '2026-11-10', nights: 1, rooms: 5, roomTypeCode: 'X99', segment: 'GROUP', groupType: '修学旅行', groupCode: 'G1' },
        { reservationCode: 'R3', bookedDate: '2026-10-05', checkInDate: '2026-11-10', nights: 1, rooms: 1, usage: 'HOUSE_USE' },
        { reservationCode: 'R4', bookedDate: '2026-10-05', checkInDate: '2026-11-10', nights: 1, rooms: 1, usage: 'COMP', noShow: true },
      ],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.unknownRoomTypeCodes).toEqual(['X99'])

    const r1 = await prisma.reservation.findFirstOrThrow({ where: { hotelId: HOTEL, reservationCode: 'R1' }, include: { roomType: true } })
    expect(r1).toMatchObject({ roomTypeCode: 'std', market: 'FIT', source: 'OTA', segment: 'INDIVIDUAL', usage: 'SALE', noShow: false })
    expect(r1.roomType?.code).toBe('STD')
    const r2 = await prisma.reservation.findFirstOrThrow({ where: { hotelId: HOTEL, reservationCode: 'R2' } })
    expect(r2).toMatchObject({ roomTypeId: null, segment: 'GROUP', groupType: '修学旅行', groupCode: 'G1' })
    expect(await prisma.reservation.findFirst({ where: { hotelId: HOTEL, reservationCode: 'R4' } })).toMatchObject({ usage: 'COMP', noShow: true })

    // 2 + 5 + COMP 1。ハウスユースは数えない
    expect(await curveAt(HOTEL, '2026-11-10', 0)).toBe(8)
  })

  it('予約番号で更新すると、送らなかった明細は残り、推移は合わせて作り直す', async () => {
    const res = await importReservations({
      mode: 'upsert',
      stayFrom: '2026-11-01',
      stayTo: '2026-11-30',
      rows: [
        // R1 は取消、R5 は新規。R2〜R4 は送らない
        { reservationCode: 'R1', bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 1, rooms: 2, cancelledDate: '2026-10-20' },
        { reservationCode: 'R5', bookedDate: '2026-11-01', checkInDate: '2026-11-10', nights: 1, rooms: 3 },
      ],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.updatedReservations).toBe(1)
    expect(await prisma.reservation.count({ where: { hotelId: HOTEL } })).toBe(5)
    const r1 = await prisma.reservation.findFirstOrThrow({ where: { hotelId: HOTEL, reservationCode: 'R1' } })
    expect(r1.cancelledDate?.toISOString().slice(0, 10)).toBe('2026-10-20')
    // R2 5 + COMP 1 + R5 3
    expect(await curveAt(HOTEL, '2026-11-10', 0)).toBe(9)
    // 30日前（10/11）は R1 2 + R2 5 + COMP 1
    expect(await curveAt(HOTEL, '2026-11-10', 30)).toBe(8)
  })

  it('予約番号で更新するとき、範囲の外へ泊が動いた予約は、範囲内に残った古い明細を置き換える', async () => {
    const res = await importReservations({
      mode: 'upsert',
      stayFrom: '2026-11-01',
      stayTo: '2026-11-30',
      // R5 は 11/10 から 12/5 へ変更（送った行は範囲の外）
      rows: [{ reservationCode: 'R5', bookedDate: '2026-11-01', checkInDate: '2026-12-05', nights: 1, rooms: 3 }],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data.outOfRange).toBe(1)
    const r5 = await prisma.reservation.findMany({ where: { hotelId: HOTEL, reservationCode: 'R5' } })
    expect(r5.map((r) => r.checkInDate.toISOString().slice(0, 10))).toEqual(['2026-12-05'])
    // 11/10 は R2 5 + COMP 1（R5 は抜ける）
    expect(await curveAt(HOTEL, '2026-11-10', 0)).toBe(6)

    // 範囲の外の新しい予約は作らない
    await importReservations({
      mode: 'upsert',
      stayFrom: '2026-11-01',
      stayTo: '2026-11-30',
      rows: [{ reservationCode: 'R8', bookedDate: '2026-11-01', checkInDate: '2026-12-06', nights: 1, rooms: 1 }],
    })
    expect(await prisma.reservation.count({ where: { hotelId: HOTEL, reservationCode: 'R8' } })).toBe(0)
  })

  it('内容の同じ予約は更新せず、変わった予約だけ更新する', async () => {
    const rows = [1, 2].map((n) => ({
      reservationCode: `UNCHANGED-${n}`,
      bookedDate: '2026-12-01',
      checkInDate: '2027-01-10',
      nights: 1,
      rooms: 1,
      channel: '公式',
    }))
    const body = { mode: 'upsert', stayFrom: '2027-01-01', stayTo: '2027-01-31', rows }
    const saved = async () => await prisma.reservation.findMany({
      where: { hotelId: HOTEL, reservationCode: { in: rows.map((r) => r.reservationCode) } },
      orderBy: { reservationCode: 'asc' },
    })

    expect((await importReservations(body)).status).toBe(200)
    const first = await saved()
    expect(first).toHaveLength(2)

    expect((await importReservations(body)).status).toBe(200)
    const second = await saved()
    // 1行だけ取り込みの心拍として触れ、もう1行は更新しない（全行を書き直さない）
    expect(second.filter((r, i) => r.updatedAt.getTime() > first[i].updatedAt.getTime())).toHaveLength(1)

    expect((await importReservations({ ...body, rows: [{ ...rows[0], channel: 'OTA' }, rows[1]] })).status).toBe(200)
    const third = await saved()
    expect(third[0].channel).toBe('OTA')
    expect(third[0].updatedAt.getTime()).toBeGreaterThan(second[0].updatedAt.getTime())
    expect(third[1].updatedAt.getTime()).toBe(second[1].updatedAt.getTime())
  })

  it('予約番号で更新するときは、全行に重ならない予約番号が要る', async () => {
    const res = await importReservations({
      mode: 'upsert',
      stayFrom: '2026-11-01',
      stayTo: '2026-11-30',
      rows: [
        { reservationCode: 'R9', bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 1, rooms: 1 },
        { reservationCode: 'R9', bookedDate: '2026-10-01', checkInDate: '2026-11-11', nights: 1, rooms: 1 },
        { bookedDate: '2026-10-01', checkInDate: '2026-11-12', nights: 1, rooms: 1 },
      ],
    })
    expect(res.status).toBe(400)
    const fields = (res.body.errors as Array<{ field: string }>).map((e) => e.field)
    expect(fields.some((f) => f.includes('reservationCode'))).toBe(true)
  })

  it('COMP を数えない設定のホテルでは、COMP を推移に数えない', async () => {
    const res = await importReservations(
      {
        stayFrom: '2026-11-01',
        stayTo: '2026-11-30',
        rows: [
          { bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 1, rooms: 2 },
          { bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 1, rooms: 4, usage: 'COMP' },
        ],
      },
      HOTEL_NO_COMP
    )
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(await curveAt(HOTEL_NO_COMP, '2026-11-10', 0)).toBe(2)
  })

  it('人の取り込みも batch なら分割を1回の論理取り込みとして確定する', async () => {
    const logical = { stayFrom: '2026-11-01', stayTo: '2026-11-30' }
    const batchId = 'human-batch-0001'
    const post = (body: Record<string, unknown>) => importReservations(body, HOTEL_BATCH_HUMAN)

    const firstBody = {
      ...logical,
      rows: [{ reservationCode: 'HUMAN-A', bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 1, rooms: 1 }],
      batch: { id: batchId, chunkIndex: 0, chunkCount: 2, ...logical },
    }
    const first = await post(firstBody)
    expect(first.status, JSON.stringify(first.body)).toBe(202)
    expect(first.body.data.receivedChunks).toBe(1)
    expect(await prisma.reservation.count({ where: { hotelId: HOTEL_BATCH_HUMAN } })).toBe(0)

    // ネットワーク断からの同じ内容の再送はそのまま受け付け、重複して数えない
    const retryFirst = await post(firstBody)
    expect(retryFirst.status, JSON.stringify(retryFirst.body)).toBe(202)
    expect(retryFirst.body.data.receivedChunks).toBe(1)

    // 同じID・同じ番号の再送で内容を差し替えられない。直すときは別IDの論理取り込みとして送る
    const changedFirst = await post({
      ...firstBody,
      rows: [{ reservationCode: 'HUMAN-X', bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 1, rooms: 1 }],
    })
    expect(changedFirst.status, JSON.stringify(changedFirst.body)).toBe(400)

    const secondBody = {
      ...logical,
      rows: [{ reservationCode: 'HUMAN-B', bookedDate: '2026-10-02', checkInDate: '2026-11-11', nights: 1, rooms: 2 }],
      batch: { id: batchId, chunkIndex: 1, chunkCount: 2, ...logical },
    }
    const second = await post(secondBody)
    expect(second.status, JSON.stringify(second.body)).toBe(200)
    expect(second.body.data.reservations).toBe(2)
    expect(await prisma.reservation.count({ where: { hotelId: HOTEL_BATCH_HUMAN } })).toBe(2)
    expect(await curveAt(HOTEL_BATCH_HUMAN, '2026-11-10', 0)).toBe(1)
    expect(await curveAt(HOTEL_BATCH_HUMAN, '2026-11-11', 0)).toBe(2)

    const retry = await post(secondBody)
    expect(retry.status, JSON.stringify(retry.body)).toBe(200)
    expect(retry.body.data.deduplicated).toBe(true)
    expect(await prisma.reservation.count({ where: { hotelId: HOTEL_BATCH_HUMAN } })).toBe(2)

    // 完了したIDを別の論理範囲で再送したら、保存済みの結果で受け付けたことにせず拒否する
    const wrongRange = await post({
      ...secondBody,
      stayFrom: '2026-12-01',
      stayTo: '2026-12-01',
      rows: [],
      batch: { ...secondBody.batch, stayFrom: '2026-12-01', stayTo: '2026-12-31' },
    })
    expect(wrongRange.status, JSON.stringify(wrongRange.body)).toBe(400)
    expect(await prisma.reservation.count({ where: { hotelId: HOTEL_BATCH_HUMAN } })).toBe(2)
    // 確定は1回だけ監査ログに残し、途中の chunk や再送では増やさない
    expect(await prisma.auditLog.count({ where: { tenantId: TENANT, entity: 'BookingCurveData', entityId: HOTEL_BATCH_HUMAN } })).toBe(1)
  })

  it('分割して送った upsert は全部そろってから1回の論理取り込みとして検証・反映する', async () => {
    const issued = await request(app)
      .post('/api/v1/settings/integration-keys')
      .set('Authorization', `Bearer ${token}`)
      .send({ hotelId: HOTEL_BATCH, name: '取得PC（分割）' })
    expect(issued.status, JSON.stringify(issued.body)).toBe(201)
    const key = issued.body.data.key
    const post = (body: Record<string, unknown>) =>
      request(app).post('/api/v1/integrations/imports/reservations').set('Authorization', `Bearer ${key}`).send(body)

    const a = (checkInDate: string) => ({ reservationCode: 'MOVE-A', bookedDate: '2026-10-01', checkInDate, nights: 1, rooms: 1 })
    const b = (checkInDate: string) => ({ reservationCode: 'MOVE-B', bookedDate: '2026-10-01', checkInDate, nights: 1, rooms: 1 })
    const initial = await post({ mode: 'upsert', stayFrom: '2026-11-10', stayTo: '2026-11-11', rows: [a('2026-11-10'), b('2026-11-11')] })
    expect(initial.status, JSON.stringify(initial.body)).toBe(200)

    const logical = { stayFrom: '2026-11-10', stayTo: '2026-11-11' }
    const batchId = 'swap-batch-0001'
    const first = await post({
      mode: 'upsert',
      stayFrom: '2026-11-11',
      stayTo: '2026-11-11',
      rows: [a('2026-11-11')],
      batch: { id: batchId, chunkIndex: 0, chunkCount: 2, ...logical },
    })
    expect(first.status, JSON.stringify(first.body)).toBe(202)
    // 1件だけでは満室の 11/11 へ A を動かせない。全部そろうまで反映しない
    expect((await prisma.reservation.findFirstOrThrow({ where: { hotelId: HOTEL_BATCH, reservationCode: 'MOVE-A' } })).checkInDate.toISOString().slice(0, 10)).toBe('2026-11-10')

    const secondBody = {
      mode: 'upsert',
      stayFrom: '2026-11-10',
      stayTo: '2026-11-10',
      rows: [b('2026-11-10')],
      batch: { id: batchId, chunkIndex: 1, chunkCount: 2, ...logical },
    }
    const second = await post(secondBody)
    expect(second.status, JSON.stringify(second.body)).toBe(200)
    expect((await prisma.reservation.findFirstOrThrow({ where: { hotelId: HOTEL_BATCH, reservationCode: 'MOVE-A' } })).checkInDate.toISOString().slice(0, 10)).toBe('2026-11-11')
    expect((await prisma.reservation.findFirstOrThrow({ where: { hotelId: HOTEL_BATCH, reservationCode: 'MOVE-B' } })).checkInDate.toISOString().slice(0, 10)).toBe('2026-11-10')
    expect(await curveAt(HOTEL_BATCH, '2026-11-10', 0)).toBe(1)
    expect(await curveAt(HOTEL_BATCH, '2026-11-11', 0)).toBe(1)

    const retry = await post(secondBody)
    expect(retry.status, JSON.stringify(retry.body)).toBe(200)
    expect(retry.body.data.deduplicated).toBe(true)
    expect(await prisma.reservation.count({ where: { hotelId: HOTEL_BATCH } })).toBe(2)
    expect(await prisma.integrationImportChunk.count({ where: { tenantId: TENANT } })).toBe(0)
  })

  it('分割取り込みでは論理範囲全体の推移を作り直し、予約が抜けた日を0にする', async () => {
    const issued = await request(app)
      .post('/api/v1/settings/integration-keys')
      .set('Authorization', `Bearer ${token}`)
      .send({ hotelId: HOTEL_BATCH_EMPTY, name: '取得PC（空範囲）' })
    expect(issued.status, JSON.stringify(issued.body)).toBe(201)
    const key = issued.body.data.key
    const post = (body: Record<string, unknown>) =>
      request(app).post('/api/v1/integrations/imports/reservations').set('Authorization', `Bearer ${key}`).send(body)

    const initial = await post({
      mode: 'upsert',
      stayFrom: '2026-11-01',
      stayTo: '2026-11-30',
      rows: [{ reservationCode: 'MOVED', bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 1, rooms: 1 }],
    })
    expect(initial.status, JSON.stringify(initial.body)).toBe(200)
    expect(await curveAt(HOTEL_BATCH_EMPTY, '2026-11-10', 0)).toBe(1)

    const batchId = 'empty-range-0001'
    const logical = { stayFrom: '2026-11-01', stayTo: '2026-11-30' }
    const second = await post({
      mode: 'upsert',
      stayFrom: '2026-11-16',
      stayTo: '2026-11-30',
      rows: [
        { reservationCode: 'MOVED', bookedDate: '2026-10-01', checkInDate: '2026-11-20', nights: 1, rooms: 1 },
        { reservationCode: 'NEW', bookedDate: '2026-10-02', checkInDate: '2026-11-21', nights: 1, rooms: 1 },
      ],
      batch: { id: batchId, chunkIndex: 0, chunkCount: 1, ...logical },
    })
    expect(second.status, JSON.stringify(second.body)).toBe(200)
    // chunk の範囲（11/16〜）だけでなく、論理範囲（11/1〜30）全体を作り直す
    expect(await curveAt(HOTEL_BATCH_EMPTY, '2026-11-10', 0)).toBe(0)
    expect(await curveAt(HOTEL_BATCH_EMPTY, '2026-11-20', 0)).toBe(1)
    expect(await curveAt(HOTEL_BATCH_EMPTY, '2026-11-21', 0)).toBe(1)
  })

  it('0件の分割取り込みを確定でき、replace では対象範囲を空にする', async () => {
    const issued = await request(app)
      .post('/api/v1/settings/integration-keys')
      .set('Authorization', `Bearer ${token}`)
      .send({ hotelId: HOTEL_BATCH_ZERO, name: '取得PC（0件）' })
    expect(issued.status, JSON.stringify(issued.body)).toBe(201)
    const key = issued.body.data.key
    const post = (body: Record<string, unknown>) =>
      request(app).post('/api/v1/integrations/imports/reservations').set('Authorization', `Bearer ${key}`).send(body)

    const initial = await post({
      mode: 'upsert',
      stayFrom: '2026-11-01',
      stayTo: '2026-11-30',
      rows: [{ reservationCode: 'ZERO-1', bookedDate: '2026-10-01', checkInDate: '2026-11-10', nights: 1, rooms: 1 }],
    })
    expect(initial.status, JSON.stringify(initial.body)).toBe(200)
    expect(await curveAt(HOTEL_BATCH_ZERO, '2026-11-10', 0)).toBe(1)

    // batch の無い0件は、ファイル選択や列対応の誤りを消せないので従来どおり止める
    const unbatched = await post({ mode: 'replace', stayFrom: '2026-11-01', stayTo: '2026-11-30', rows: [] })
    expect(unbatched.status).toBe(400)
    expect(await prisma.reservation.count({ where: { hotelId: HOTEL_BATCH_ZERO } })).toBe(1)

    // upsert は「送らなかった行を消す」取り込みではない。0件で既存の予約を消さない
    const emptyUpsert = await post({
      mode: 'upsert',
      stayFrom: '2026-11-01',
      stayTo: '2026-11-30',
      rows: [],
      batch: { id: 'zero-upsert-0001', chunkIndex: 0, chunkCount: 1, stayFrom: '2026-11-01', stayTo: '2026-11-30' },
    })
    expect(emptyUpsert.status, JSON.stringify(emptyUpsert.body)).toBe(200)
    expect(await prisma.reservation.count({ where: { hotelId: HOTEL_BATCH_ZERO } })).toBe(1)
    expect(await curveAt(HOTEL_BATCH_ZERO, '2026-11-10', 0)).toBe(1)

    // OTBの取り込みで観測された過去の予約数は、0件になった今の状態とは別の履歴なので残す
    await prisma.bookingCurveData.create({
      data: { tenantId: TENANT, hotelId: HOTEL_BATCH_ZERO, stayDate: new Date('2026-11-10T00:00:00Z'), daysBefore: 2, roomsBooked: 7 },
    })

    // replace は範囲全体の完全な明細なので、明示された0件で予約と今の推移を空にする
    const emptyReplace = await post({
      mode: 'replace',
      stayFrom: '2026-11-01',
      stayTo: '2026-11-30',
      rows: [],
      batch: { id: 'zero-replace-001', chunkIndex: 0, chunkCount: 1, stayFrom: '2026-11-01', stayTo: '2026-11-30' },
    })
    expect(emptyReplace.status, JSON.stringify(emptyReplace.body)).toBe(200)
    expect(emptyReplace.body.data.reservations).toBe(0)
    expect(emptyReplace.body.data.total).toBeGreaterThan(0)
    expect(await prisma.reservation.count({ where: { hotelId: HOTEL_BATCH_ZERO } })).toBe(0)
    expect(await curveAt(HOTEL_BATCH_ZERO, '2026-11-10', 0)).toBe(0)
    expect(await curveAt(HOTEL_BATCH_ZERO, '2026-11-10', 2)).toBe(7)
  })

  it('連携キーの受け口は 1MB を超える本文を受け、人の取り込みは 1MB で止める', async () => {
    const issued = await request(app)
      .post('/api/v1/settings/integration-keys')
      .set('Authorization', `Bearer ${token}`)
      .send({ hotelId: HOTEL, name: '取得PC' })
    expect(issued.status, JSON.stringify(issued.body)).toBe(201)
    // 取り消し済みの明細 5000 行（推移の室数は客室数を超えない）。1行200バイト余りで 1MB を超える
    const rows = Array.from({ length: 5000 }, (_, i) => ({
      reservationCode: `BULK-${String(i).padStart(6, '0')}-${'x'.repeat(80)}`,
      channel: 'c'.repeat(90),
      bookedDate: '2026-10-01',
      checkInDate: '2026-12-01',
      nights: 1,
      rooms: 1,
      cancelledDate: '2026-10-02',
    }))
    const body = { stayFrom: '2026-12-01', stayTo: '2026-12-01', rows }
    expect(JSON.stringify(body).length).toBeGreaterThan(1024 * 1024)

    const viaKey = await request(app)
      .post('/api/v1/integrations/imports/reservations')
      .set('Authorization', `Bearer ${issued.body.data.key}`)
      .send(body)
    expect(viaKey.status, JSON.stringify(viaKey.body).slice(0, 500)).toBe(200)
    expect(viaKey.body.data.reservations).toBe(5000)

    const viaHuman = await importReservations(body)
    expect(viaHuman.status).toBe(413)

    // 本文を読む前の認証拒否は integrationEarlyRejection.test.ts で、
    // ヘッダーだけ送って本文の送信完了を待たずに401が返ることを検証する。
  })

  it('予約区分ごとに月をまたぐ室料を按分し、未確認・室料欠損・別館を混ぜない', async () => {
    const base = { bookedDate: '2026-01-01', checkInDate: '2026-02-01', nights: 1, rooms: 1 }
    const period = { stayFrom: '2026-02-01', stayTo: '2026-02-02' }
    const fit = { ...base, segment: 'INDIVIDUAL', revenue: 20000 }
    expect((await importReservations({ ...period, rows: [{ ...fit, groupType: '修学旅行' }] })).status).toBe(400)
    expect((await importReservations({ ...period, rows: [{ ...fit, revenue: 90000 }] }, HOTEL_NO_COMP)).status).toBe(200)
    const res = await importReservations({ ...period, rows: [
      fit, { ...fit, rooms: 2, revenue: 50000 },
      { ...base, checkInDate: '2026-01-31', nights: 2, rooms: 3, revenue: 60000, segment: 'GROUP', groupType: '修学旅行' },
      { ...base, revenue: 12000 }, { ...base, segment: 'GROUP' },
      { ...fit, noShow: true }, { ...fit, cancelledDate: '2026-01-03' }, { ...fit, usage: 'HOUSE_USE' },
    ] })
    expect(res.status).toBe(200)
    const get = (url: string) => request(app).get('/api/v1/' + url + '&hotelId=' + HOTEL).set('Authorization', 'Bearer ' + token)
    const kpi = await get('dashboard/kpi?year=2026&month=2')
    expect(kpi.body.data.segmentAdr).toEqual({
      total: { roomNights: 7, adr: 16000, roomRevenue: 112000 }, individual: { roomNights: 3, adr: 23333, roomRevenue: 70000 },
      group: { roomNights: 3, adr: 10000, roomRevenue: 30000 }, unknownRoomNights: 1, unpricedRoomNights: 1,
      groupTypes: [{ groupType: '修学旅行', roomNights: 3, adr: 10000, roomRevenue: 30000 }],
    })
    const curve = await get('daily/booking-curve?date=2026-02-01')
    expect(curve.body.data.adrHistory.at(-1)).toMatchObject({ adr: 16000, individualAdr: 23333, groupAdr: 10000 })
  })
})
