import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import request from 'supertest'
import type { Server } from 'node:http'
import { once } from 'node:events'
import { PrismaClient } from '@prisma/client'
import bcrypt from 'bcryptjs'
import { randomBytes, createHash } from 'node:crypto'
import { todayJst, addUtcDays } from '../lib/date.js'
import { loadSegmentAdr } from '../services/segmentAdr.js'
import { config } from '../lib/config.js'
import { lockHotelForRecomputeClaim, processCaptureRecomputations } from '../services/captureRecomputeService.js'
import { answerChat } from '../services/aiChat.js'
import type { MessagesClient } from '../services/externalSignals/agent/collect.js'

const suite = process.env.DATABASE_URL ? describe : describe.skip
suite('毎日の予約取得: 履歴・最新値・計算・UIの施設分離 (Task-readiness)', () => {
  let app: Server
  const db = new PrismaClient()
  const A = 'capturetest-a', B = 'capturetest-b', C = 'capturetest-c'
  const today = todayJst(), stay = addUtcDays(today, 10)
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  let keyA: string, keyB: string, token: string
  const base = '/api/v1/integrations/imports/reservation-snapshots'
  const r = (rooms = 2, revenue = 10000) => ({ reservationCode: 'SAME-PMS-ID', bookedDate: iso(addUtcDays(today, -3)), checkInDate: iso(stay), nights: 1, rooms, revenue, guests: 4, roomTypeCode: 'TWN', channel: '直販' })
  const capture = (runId: string, rows = [r()], extra: object = {}) => ({ runId, capturedAt: new Date().toISOString(), stayFrom: iso(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))), stayTo: iso(new Date(Date.UTC(stay.getUTCFullYear(), stay.getUTCMonth() + 1, 0))), expectedChunks: 1, chunkIndex: 0, rows, ...extra })
  const post = (path: string, body: object, key = keyA) => request(app).post(path).set('Authorization', `Bearer ${key}`).send(body)
  const commit = (runId: string, expectedRows = 1, key = keyA) => post(`${base}/commit`, { runId, expectedRows, complete: true }, key)
  async function clean() {
    await db.auditLog.deleteMany({ where: { tenantId: { in: [A, B] } } })
    await db.user.deleteMany({ where: { tenantId: { in: [A, B] } } })
    await db.tenant.deleteMany({ where: { id: { in: [A, B] } } })
  }
  beforeAll(async () => {
    app = (await import('../app.js')).app.listen(0, '127.0.0.1')
    await once(app, 'listening')
    await clean()
    for (const id of [A, B]) await db.tenant.create({ data: { id, code: id, name: id } })
    for (const [id, tenantId] of [[A, A], [B, B], [C, A]]) {
      await db.hotel.create({ data: { id, tenantId, name: id, totalRooms: 50 } })
      await db.roomType.create({ data: { tenantId, hotelId: id, code: 'TWN', name: 'ツイン', capacity: 2, count: 50 } })
    }
    const keys = []
    for (const id of [A, B]) {
      const key = `rsk_${randomBytes(32).toString('base64url')}`
      await db.integrationKey.create({ data: { tenantId: id, hotelId: id, name: 'test', keyHash: createHash('sha256').update(key).digest('hex'), keyPrefix: key.slice(0, 12) } })
      keys.push(key)
    }
    ;[keyA, keyB] = keys
    await db.user.create({ data: { email: 'capturetest@example.com', password: await bcrypt.hash('Test12345', 10), name: 'test', role: 'ADMIN', tenantId: A } })
    token = (await request(app).post('/api/v1/auth/login').send({ email: 'capturetest@example.com', password: 'Test12345' })).body.data.tokens.accessToken
  })
  afterAll(async () => { app?.close(); await clean(); await db.$disconnect() })

  it('他社・同じ契約の別施設を指定した送信は拒否する', async () => {
    for (const hotelId of [B, C]) expect((await post(base, { ...capture('wrong'), hotelId })).status).toBe(403)
    expect(await db.reservationCapture.count({ where: { hotelId: { in: [B, C] } } })).toBe(0)
  })
  it('個人情報の余分な列を拒否し、確定前はUIの予約を変えない', async () => {
    expect((await post(base, capture('pii', [{ ...r(), guestName: '送ってはいけない' } as ReturnType<typeof r>]))).status).toBe(400)
    const result = await post(base, capture('incomplete', [r()], { expectedChunks: 2 }))
    expect(result.status, JSON.stringify(result.body)).toBe(200)
    expect((await commit('incomplete')).status).toBe(409)
    expect(await db.reservation.count({ where: { hotelId: A } })).toBe(0)
  })
  it('同じ予約番号でも他社を更新せず、再送を重複させずに最新値・履歴を保存する', async () => {
    expect((await post(base, capture('chain-b', [r(9, 99999)]), keyB)).status).toBe(200)
    expect((await commit('chain-b', 1, keyB)).status).toBe(200)
    const body = { ...capture('first'), rows: [{ ...r(), segment: 'GROUP', groupType: '一般団体' }] }
    expect((await post(base, body)).status).toBe(200)
    expect((await post(base, body)).body.data.duplicate).toBe(true)
    expect((await post(base, { ...body, rows: [r(3)] })).status).toBe(409)
    expect((await commit('first')).body.data.status).toBe('APPLIED')
    expect((await commit('first')).body.data.duplicate).toBe(true)
    expect((await db.reservation.findFirstOrThrow({ where: { hotelId: B } })).rooms).toBe(9)
    expect(await db.reservation.findFirstOrThrow({ where: { hotelId: A } })).toMatchObject({ rooms: 2, segment: 'GROUP', groupType: '一般団体' })
    expect(await db.reservation.count({ where: { hotelId: C } })).toBe(0)
  })
  it('再計算の確保中も別接続から同じ施設の予約を登録できる', async () => {
    const reservationCode = 'RECOMPUTE-LOCK-PROBE'
    await db.$transaction(async (claim) => {
      await lockHotelForRecomputeClaim(claim, A)
      // 必ずロックを保持したまま別トランザクションで外部キーを確認する。
      await db.$transaction(async (writer) => {
        await writer.$executeRaw`SET LOCAL lock_timeout = '1s'`
        const row = await writer.reservation.create({
          data: { tenantId: A, hotelId: A, reservationCode, bookedDate: today, checkInDate: stay, nights: 1, rooms: 1 },
        })
        expect(row.hotelId).toBe(A)
        await writer.reservation.delete({ where: { id: row.id, tenantId: A, hotelId: A } })
      })
    }, { timeout: 10_000 })
  })

  it('予約明細の取り込みと確定がホテル行ロックでデッドロックしない', async () => {
    const runId = 'lock-order'
    expect((await post(base, capture(runId, [r()]))).status).toBe(200)

    let lockAcquired!: () => void
    let startInsert!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const insert = new Promise<void>((resolve) => { startInsert = resolve })
    // 予約明細の取り込み側が先に reservation-import を持ち、確定側が先にホテル行を持つと、
    // 外部キー確認の行ロックと advisory lock が互いに待ち合う
    const directImport = db.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('reservation-import'), hashtext(${A}))`
      lockAcquired()
      await insert
      await tx.reservation.create({
        data: {
          tenantId: A,
          hotelId: A,
          reservationCode: 'LOCK-ORDER-DIRECT',
          bookedDate: today,
          checkInDate: addUtcDays(stay, 40),
          nights: 1,
          rooms: 1,
        },
      })
    }, { timeout: 10_000 }).then(() => 'ok', () => 'error')
    await Promise.race([acquired, directImport])

    try {
      const committing = commit(runId).then((res) => res)
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await db.$queryRaw<Array<{ granted: boolean }>>`
          SELECT granted
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND classid = hashtext('reservation-import')
            AND objid = hashtext(${A})
            AND NOT granted
        `
        if (waiting.length > 0) break
        if (attempt === 99) throw new Error('確定が予約取り込みのロックを待ちませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      startInsert()
      const [directResult, res] = await Promise.all([directImport, committing])
      expect(directResult).toBe('ok')
      expect(res.status, JSON.stringify(res.body)).toBe(200)
    } finally {
      startInsert()
      await directImport.catch(() => undefined)
      await db.reservation.deleteMany({ where: { tenantId: A, reservationCode: 'LOCK-ORDER-DIRECT' } })
    }
  })

  it('新しい取得を反映しても前の取得内容は残り、古い取得の遅着は最新値を巻き戻さない', async () => {
    expect((await post(base, { ...capture('new'), rows: [{ ...r(4, 20000), segment: 'INDIVIDUAL' }] })).status).toBe(200)
    expect((await commit('new')).body.data.status).toBe('APPLIED')
    expect(await db.reservation.findFirstOrThrow({ where: { hotelId: A } })).toMatchObject({ individualConfirmed: true, groupType: null })
    const comparison = await request(app).get('/api/v1/dashboard/bookings/comparison')
      .query({ hotelId: A, year: stay.getUTCFullYear(), month: stay.getUTCMonth() + 1, baseDate: iso(today) }).set('Authorization', `Bearer ${token}`)
    expect(comparison.status, JSON.stringify(comparison.body)).toBe(200)
    // A later capture on the same day is the observation for that day.
    expect(comparison.body.data.source).toBe('snapshot')
    expect(comparison.body.data.before.revenue).toBe(20000)
    const first = await db.reservationCapture.findUniqueOrThrow({ where: { hotelId_runId: { hotelId: A, runId: 'first' } }, include: { chunks: true } })
    expect((first.chunks[0].rows as Array<{ revenue: number }>)[0].revenue).toBe(10000)
    expect((await post(base, capture('old', [r(1)], { capturedAt: new Date(Date.now() - 86400000).toISOString() }))).status).toBe(200)
    expect((await commit('old')).body.data.status).toBe('ARCHIVED')
    expect((await db.reservation.findFirstOrThrow({ where: { hotelId: A } })).revenue).toBe(20000)
    const past = await request(app).get('/api/v1/dashboard/bookings/comparison')
      .query({ hotelId: A, year: stay.getUTCFullYear(), month: stay.getUTCMonth() + 1, baseDate: iso(addUtcDays(today, -1)) }).set('Authorization', `Bearer ${token}`)
    expect(past.status).toBe(200)
    expect(past.body.data.before.revenue).toBe(10000)
    expect(past.body.data.current.revenue).toBe(20000)

  })
  it('受信データを在庫・分析・チャットに渡し、他社の数値を参照しない', async () => {
    const get = (path: string, query: object) => request(app).get(path).query({ hotelId: A, ...query }).set('Authorization', `Bearer ${token}`)
    const inventory = await get('/api/v1/dashboard/inventory', { start: iso(stay), days: 1, compareDays: 7 })
    expect(inventory.status, JSON.stringify(inventory.body)).toBe(200)
    expect(inventory.body.data.rows[0].totalRemaining).toBe(46)
    const types = await get('/api/v1/analysis/room-types', { year: stay.getUTCFullYear(), month: stay.getUTCMonth() + 1 })
    expect(types.status, JSON.stringify(types.body)).toBe(200)
    expect(types.body.data.roomTypes.find((x: { code: string }) => x.code === 'TWN').soldRooms).toBe(4)
    const prompts: string[] = []
    const client: MessagesClient = { create: (async (args: { system: Array<{ text: string }> }) => {
      prompts.push(args.system.map((s) => s.text).join('\n'))
      return { model: 'test', stop_reason: 'end_turn', content: [{ type: 'text', text: '残室は46室です。' }], usage: { input_tokens: 1, output_tokens: 1 } }
    }) as unknown as MessagesClient['create'] }
    await answerChat(client, { hotelId: A, messages: [{ role: 'user', content: `${stay.getUTCMonth() + 1}/${stay.getUTCDate()}の残室は？` }] }, today)
    expect(prompts[0]).toContain('"remainingRooms":46')
    expect(prompts[0]).not.toContain(B)
    expect(prompts[0]).not.toContain('99999')
    const ask = () => request(app).post('/api/v1/chat').set('Authorization', `Bearer ${token}`).send({
      hotelId: A, messages: [{ role: 'user', content: `${stay.getUTCMonth() + 1}月${stay.getUTCDate()}日の残室と推奨ランクは？` }],
    })
    if (!process.env.ANTHROPIC_API_KEY) {
      const pending = await ask()
      expect(pending.body.data.reply).toContain('再計算中')
      expect(pending.body.data.reply).toContain('残室 46室')
      expect(pending.body.data.reply).not.toContain('99,999')
    }
    const jobs = await processCaptureRecomputations()
    if (!process.env.ANTHROPIC_API_KEY) {
      const calculated = await ask()
      expect(calculated.body.data.reply).not.toContain('再計算中')
      expect(calculated.body.data.reply).toContain('予約売上 20,000円')
    }
    expect(jobs.filter((j) => j.hotelId === A).every((j) => j.ok)).toBe(true)
    expect(await db.aiPriceRecommendation.count({ where: { hotelId: A } })).toBeGreaterThan(0)
    expect(await db.aiPriceRecommendation.count({ where: { hotelId: C } })).toBe(0)
  })
  it('同じ施設に滞留した受信後の再計算は1回に束ねる', async () => {
    const hotelId = 'capture-recompute-batch-hotel'
    await db.hotel.create({ data: { id: hotelId, tenantId: A, name: hotelId, totalRooms: 50 } })
    await db.roomType.create({ data: { tenantId: A, hotelId, code: 'TWN', name: 'ツイン', capacity: 2, count: 50 } })
    try {
      const baseTime = Date.now() - 3_600_000
      await db.reservationCapture.createMany({
        data: [0, 1, 2].map((index) => ({
          tenantId: A,
          hotelId,
          runId: `backlog-${index}`,
          capturedAt: new Date(baseTime + index * 60_000),
          stayFrom: today,
          stayTo: stay,
          expectedChunks: 1,
          status: 'APPLIED',
          committedAt: new Date(baseTime + index * 60_000),
          recomputeStatus: 'PENDING',
        })),
      })

      const jobs = await processCaptureRecomputations()
      const mine = jobs.filter((job) => job.hotelId === hotelId)
      expect(mine).toHaveLength(1)
      expect(mine[0]).toMatchObject({ ok: true, captures: 3 })
      expect(await db.reservationCapture.count({ where: { hotelId, recomputeStatus: 'SUCCEEDED' } })).toBe(3)
      expect(await db.integrationRun.count({ where: { hotelId, kind: 'recompute', status: 'SUCCEEDED' } })).toBe(1)
    } finally {
      await db.hotel.deleteMany({ where: { id: hotelId } })
    }
  })
  it('滞留50件超でも別施設を処理し、期限切れと失敗を再試行し、処理中の追加分は次回へ残す', async () => {
    const forecast = await import('../services/forecast/forecastService.js')
    const hotels = ['queue-backlog', 'queue-other']
    const baseTime = Date.now() - 3600000
    const row = (hotelId: string, i: number) => ({
      tenantId: A, hotelId, runId: 'queue-' + i, capturedAt: new Date(baseTime + i * 1000),
      stayFrom: today, stayTo: addUtcDays(today, 91 + i), expectedChunks: 1, status: 'APPLIED',
      committedAt: new Date(baseTime + i * 1000), recomputeStatus: 'PENDING',
    })
    const original = forecast.recomputeForecastService
    const spy = vi.spyOn(forecast, 'recomputeForecastService')
    try {
      await db.hotel.createMany({data: hotels.map(id => ({tenantId: A, id, name: id, totalRooms: 50}))})
      await db.reservationCapture.createMany({data: [
        ...Array.from({length: 51}, (_, i) => row(hotels[0], i)),
        {...row(hotels[1], 52), recomputeStatus: 'RUNNING', recomputeLease: new Date(baseTime)},
      ]})
      spy.mockImplementation(async (...args) => {
        if (args[0] === hotels[0]) {
          await db.reservationCapture.create({ data: row(hotels[0], 53) })
          throw new Error('private-test-message')
        }
        return original(...args)
      })
      const first = await processCaptureRecomputations()
      expect(first).toEqual(expect.arrayContaining([
        expect.objectContaining({ hotelId: hotels[0], ok: false, captures: 51 }),
        expect.objectContaining({ hotelId: hotels[1], ok: true, captures: 1 }),
      ]))
      expect(spy).toHaveBeenCalledWith(hotels[0], today, addUtcDays(today, 141))
      expect(await db.reservationCapture.count({where: { hotelId: hotels[0], recomputeStatus: 'PENDING' }})).toBe(1)
      spy.mockRestore()
      const retry = await processCaptureRecomputations()
      expect(retry.find(j => j.hotelId === hotels[0])).toMatchObject({ok: true, captures: 52})
      expect(await db.reservationCapture.count({where: { hotelId: hotels[0], recomputeStatus: 'SUCCEEDED', recomputeError: null }})).toBe(52)
    } finally {
      spy.mockRestore()
      await db.hotel.deleteMany({where: {id: {in: hotels}, tenantId: A}})
    }
  })

  it('不正な後半の行で確定全体が失敗し、最新値を一部だけ変えない', async () => {
    const bad = capture('bad', [r(5)])
    expect((await post(base, { ...bad, expectedChunks: 2 })).status).toBe(200)
    expect((await post(base, { ...bad, expectedChunks: 2, chunkIndex: 1, rows: [{ ...r(51), reservationCode: 'TOO-MANY' }] })).status).toBe(200)
    expect((await commit('bad', 2)).status).toBe(400)
    expect((await db.reservation.findFirstOrThrow({ where: { hotelId: A } })).rooms).toBe(4)
  })
  it('停止した部屋タイプに残る予約を確定でき、タイプに結んだまま保存する', async () => {
    const type = await db.roomType.findFirstOrThrow({ where: { hotelId: A, code: 'TWN' } })
    const inactiveStay = addUtcDays(today, 150)
    await db.roomType.update({ where: { id: type.id }, data: { isActive: false } })
    try {
      const row = { ...r(), reservationCode: 'INACTIVE-TYPE', checkInDate: iso(inactiveStay) }
      const body = capture('inactive-type', [row], { stayFrom: iso(inactiveStay), stayTo: iso(inactiveStay) })
      expect((await post(base, body)).status).toBe(200)
      const res = await commit('inactive-type')
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect((await db.reservation.findFirstOrThrow({ where: { hotelId: A, reservationCode: 'INACTIVE-TYPE' } })).roomTypeId).toBe(type.id)
    } finally {
      await db.roomType.update({ where: { id: type.id }, data: { isActive: true } })
      await db.reservation.deleteMany({ where: { hotelId: A, reservationCode: 'INACTIVE-TYPE' } })
      await db.bookingCurveData.deleteMany({ where: { hotelId: A, stayDate: inactiveStay } })
      await db.reservationCapture.deleteMany({ where: { hotelId: A, runId: 'inactive-type' } })
    }
  })

  it('TL料金変更画面: 施設・料金グループ・部屋タイプを混ぜずに現在ランクを返す', async () => {
    await db.hotel.update({ where: { id: A }, data: { scRateGroupCode: 'BASE' } })
    await db.hotel.update({ where: { id: B }, data: { scRateGroupCode: 'BASE' } })
    const path = '/api/v1/integrations/imports/site-controller-rates'
    const body = { runId: 'tl-first', source: 'TL_LINCOLN', capturedAt: new Date(Date.now() - 1000).toISOString(), rateGroupCode: 'BASE', roomTypeCode: '', stayFrom: iso(stay), stayTo: iso(stay), complete: true, rows: [{ date: iso(stay), rankCode: 'TL-A1', price1P: 12000 }] }
    expect((await post(path, { ...body, hotelId: B })).status).toBe(403)
    const trial = await post(path, { ...body, dryRun: true, complete: false })
    expect(trial.status).toBe(200)
    expect(trial.body.data).toEqual({ dryRun: true, duplicate: false, rows: 1, runId: body.runId })
    expect((await post(path, { ...body, complete: false })).status).toBe(400)
    expect(await db.siteControllerCapture.count({ where: { hotelId: A } })).toBe(0)
    const accepted = await post(path, body)
    expect(accepted.status).toBe(200)
    const { receiptId, receivedAt } = accepted.body.data
    expect(receiptId).toBeTruthy()
    expect(receivedAt).toBeTruthy()
    expect((await post(path, body)).body.data).toMatchObject({ duplicate: true, receiptId, receivedAt })
    expect((await post(path, { ...body, runId: 'different-id', rows: [{ date: iso(stay), rankCode: 'WRONG' }] })).status).toBe(409)
    expect((await post(path, { ...body, rows: [{ date: iso(stay), rankCode: 'CHANGED' }] })).status).toBe(409)
    expect((await post(path, { ...body, runId: 'tl-other-chain', rows: [{ date: iso(stay), rankCode: 'OTHER-CHAIN' }] }, keyB)).status).toBe(200)
    expect((await post(path, { ...body, runId: 'tl-other-group', rateGroupCode: 'OTHER', rows: [{ date: iso(stay), rankCode: 'OTHER-GROUP' }] })).status).toBe(200)
    expect((await post(path, { ...body, runId: 'tl-type', roomTypeCode: 'TWN', rows: [{ date: iso(stay), rankCode: 'TYPE-TWN' }] })).status).toBe(200)
    expect((await post(path, { ...body, runId: 'tl-incomplete', stayTo: iso(addUtcDays(stay, 1)) })).status).toBe(400)
    const getCalendar = (extra: object = {}) => request(app).get('/api/v1/pricing/calendar').query({ hotelId: A, year: stay.getUTCFullYear(), month: stay.getUTCMonth() + 1, ...extra }).set('Authorization', `Bearer ${token}`)
    const all = await getCalendar()
    expect(all.status, JSON.stringify(all.body)).toBe(200)
    const observed = all.body.data.calendar.find((d: { date: string }) => d.date === iso(stay))
    expect(observed.currentScRankCode).toBe('TL-A1')
    expect(observed.recommendedRank).toBeNull()
    expect(observed.recommendationHold).toBe('料金ランク未登録')
    expect((await post(path, { ...body, dryRun: true, complete: false })).body.data.duplicate).toBe(true)
    expect(observed.currentScReceiptId).toBe(receiptId)
    expect(observed.currentScReceivedAt).toBe(receivedAt)
    const history = await request(app).get('/api/v1/settings/integration-runs')
      .query({ hotelId: A, limit: 50 }).set('Authorization', `Bearer ${token}`)
    expect(history.status).toBe(200)
    expect(history.body.data.latestTl).toMatchObject({ receiptId, receivedAt, capturedAt: body.capturedAt, rateGroupCode: 'BASE' })
    expect(history.body.data.runs.filter((r: {message: string | null}) => r.message?.includes(receiptId))).toHaveLength(2)
    const { dailyChat } = await import('../services/dailyChat.js')
    const answer = await dailyChat(A, `${stay.getUTCFullYear()}年${stay.getUTCMonth()+1}月${stay.getUTCDate()}日の現在ランクは？`, today)
    expect(answer).toContain('TL現在ランク TL-A1（BASE、')
    expect(answer).not.toContain('OTHER-GROUP')
    expect(observed.currentRevenue).toBe(20000)
    expect(observed.onHandGuests).toBe(4)
    const type = await db.roomType.findFirstOrThrow({ where: { hotelId: A, code: 'TWN' } })
    const typed = await getCalendar({ roomTypeId: type.id })
    expect(typed.body.data.calendar.find((d: { date: string }) => d.date === iso(stay)).currentScRankCode).toBe('TYPE-TWN')
    const prompts: string[] = []
    const client: MessagesClient = { create: (async (args: { system: Array<{ text: string }> }) => {
      prompts.push(args.system.map((s) => s.text).join('\n'))
      return { model: 'test', stop_reason: 'end_turn', content: [{ type: 'text', text: '現在はTL-A1です。' }], usage: { input_tokens: 1, output_tokens: 1 } }
    }) as unknown as MessagesClient['create'] }
    await answerChat(client, { hotelId: A, messages: [{ role: 'user', content: `${stay.getUTCMonth() + 1}/${stay.getUTCDate()}の現在ランクは？` }] }, today)
    expect(prompts[0]).toContain('TL-A1')
    expect(prompts[0]).not.toContain(receiptId)
    expect(prompts[0]).not.toContain('OTHER-CHAIN')
    expect(prompts[0]).not.toContain('OTHER-GROUP')
    expect(prompts[0]).not.toContain('TYPE-TWN')
  })

  it('TL専用の施設では別プラン・別グループ・PMSの送信を拒否する', async () => {
    const path = '/api/v1/integrations/imports/site-controller-rates'
    const binding = { tenantId: A, hotelId: A, apiBaseUrl: 'https://test.example.com', facilityId: 'example',
      facilityName: A, netGroup: 'テスト', plans: ['朝食'], rateGroupCode: 'BASE', roomTypeCode: '' }
    await db.hotel.update({ where: { id: A }, data: { scRateGroupCode: 'BASE' } })
    config.TL_OBSERVATION_BINDINGS.push(binding)
    try {
      const capturedAt = new Date().toISOString()
      const digest = (plan: string) => createHash('sha256').update(JSON.stringify([
        'TL-v1', binding.apiBaseUrl, A, binding.facilityId, A, binding.netGroup, [plan], 'BASE', '', capturedAt, [iso(stay) + ',BR'],
      ])).digest('hex')
      const data = { hotelId: A, runId: digest('朝食'), source: 'TL_LINCOLN', capturedAt, rateGroupCode: 'BASE',
        roomTypeCode: '', stayFrom: iso(stay), stayTo: iso(stay), complete: false, dryRun: true, rows: [{ date: iso(stay), rankCode: 'BR' }] }
      expect((await post(path, data)).status).toBe(200)
      expect((await post(path, { ...data, runId: digest('夕食') })).status).toBe(403)
      expect((await post(path, { ...data, rateGroupCode: 'OTHER' })).status).toBe(403)
      expect((await post(path, { ...data, rows: [{ date: iso(stay), rankCode: 'BQ' }] })).status).toBe(403)
      expect((await post(base, capture('pms-blocked'))).status).toBe(403)
      const { getIntegrationRunsService } = await import('../services/integrationRunService.js')
      const later = addUtcDays(today, 5)
      expect((await getIntegrationRunsService(A, 10, later)).stale).toBe(false)
      Object.assign(binding, { allowReservationSnapshots: true, roomTypeCode: 'TWN' })
      expect((await getIntegrationRunsService(A, 10, later)).stale).toBe(true)
      expect((await post(base, { ...capture('mixed-other'), hotelId: B })).status).toBe(403)
      expect((await post(base, capture('mixed-pms'))).status).toBe(200)
      expect((await commit('mixed-pms')).status).toBe(200)
      expect((await post(path, data)).status).toBe(403)
      const runId = createHash('sha256').update(JSON.stringify([
        'TL-v1', binding.apiBaseUrl, A, binding.facilityId, A, binding.netGroup, ['朝食'], 'BASE', 'TWN', capturedAt, [iso(stay) + ',BR'],
      ])).digest('hex')
      const mixed = { ...data, roomTypeCode: 'TWN', runId }
      expect((await post(path, mixed)).status).toBe(200)
      expect((await post(path, { ...mixed, complete: true, dryRun: false })).status).toBe(200)
      const { tlObservationScope } = await import('../services/integrationRunService.js')
      expect(tlObservationScope(A, A, 'BASE')).toEqual({ rateGroupCode: 'BASE', roomTypeCode: 'TWN' })
      expect(tlObservationScope(B, A, 'BASE').rateGroupCode).toBeNull()
      const { loadSiteControllerDays } = await import('../services/siteControllerCaptureService.js')
      expect((await loadSiteControllerDays(A, stay, stay)).get(iso(stay))?.rankCode).toBe('BR')
      expect((await loadSiteControllerDays(A, stay, stay, 'OTHER')).size).toBe(0)
    } finally {
      config.TL_OBSERVATION_BINDINGS.pop()
    }
  })

  it('予約ゼロの完全な取得も保存し、当日のOTBをゼロにする', async () => {
    expect((await post(base, capture('zero', []))).status).toBe(200)
    expect((await commit('zero', 0)).status).toBe(200)
    expect(await db.reservation.count({ where: { hotelId: A } })).toBe(0)
    const curve = await db.bookingCurveData.findFirstOrThrow({ where: { hotelId: A, stayDate: stay, daysBefore: 10 } })
    expect(curve.roomsBooked).toBe(0)
    const type = await db.roomType.findFirstOrThrow({ where: { hotelId: A, code: 'TWN' } })
    for (const extra of [{}, { roomTypeId: type.id }]) {
      const result = await request(app).get('/api/v1/pricing/calendar').query({ hotelId: A, year: stay.getUTCFullYear(), month: stay.getUTCMonth() + 1, ...extra }).set('Authorization', `Bearer ${token}`)
      expect(result.status).toBe(200)
      const day = result.body.data.calendar.find((d: { date: string }) => d.date === iso(stay))
      expect(day.recommendationHold).toBe('再計算中')
      expect(day.recommendedRank).toBeNull()
      expect(day.predictedOccupancy).toBeNull()
      expect(day.onHandRooms).toBe(0)
      expect(day.onHandGuests).toBe(0)
      expect(day.currentRevenue).toBe(0)
    }
  })

  it('滞在中の予約が抜けた取得で消さず、過剰予約は受け取り、先の予約の急減は確認なしに確定しない', async () => {
    const hotelId = `${A}-guards`
    await db.hotel.create({ data: { id: hotelId, tenantId: A, name: hotelId, totalRooms: 30 } })
    await db.roomType.create({ data: { tenantId: A, hotelId, code: 'TWN', name: 'ツイン', capacity: 2, count: 30 } })
    const key = `rsk_${randomBytes(32).toString('base64url')}`
    await db.integrationKey.create({ data: { tenantId: A, hotelId, name: 'test', keyHash: createHash('sha256').update(key).digest('hex'), keyPrefix: key.slice(0, 12) } })
    try {
      const from = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
      const early = { ...r(1), reservationCode: 'EARLY', bookedDate: iso(addUtcDays(from, -30)), checkInDate: iso(addUtcDays(from, -2)), nights: 4 }
      // 30室の施設に31室
      const future = Array.from({ length: 31 }, (_, i) => ({ ...r(1), reservationCode: `F${i}` }))
      const send = async (runId: string, rows: ReturnType<typeof r>[], extra: object = {}) => {
        expect((await post(base, capture(runId, rows), key)).status).toBe(200)
        return post(`${base}/commit`, { runId, expectedRows: rows.length, complete: true, ...extra }, key)
      }
      const first = await send('guards-1', [early, ...future])
      expect(first.status, JSON.stringify(first.body)).toBe(200)
      expect((await db.bookingCurveData.findFirstOrThrow({ where: { hotelId, stayDate: stay, daysBefore: 10 } })).roomsBooked).toBe(31)

      expect((await send('guards-2', future)).status).toBe(200)
      expect(await db.reservation.count({ where: { hotelId, reservationCode: 'EARLY' } })).toBe(1)

      const dropped = await send('guards-3', [])
      expect(dropped.status).toBe(409)
      expect(dropped.body.error).toContain('31 件から 0 件')
      expect(await db.reservation.count({ where: { hotelId } })).toBe(32)
      expect((await post(`${base}/commit`, { runId: 'guards-3', expectedRows: 0, complete: true, confirmLargeDrop: true }, key)).status).toBe(200)
      expect(await db.reservation.count({ where: { hotelId } })).toBe(1)
    } finally {
      await db.hotel.delete({ where: { id: hotelId } })
    }
  })
  it('同一契約の別施設や他社の取得に左右されず、古い予約・失敗・計算日時の逆転を区別する', async () => {
    const { loadRecommendationHold } = await import('../services/recommendationHold.js')
    const where = { hotelId_runId: { hotelId: A, runId: 'zero' } }
    const hold = async (id: string) => loadRecommendationHold(id, stay, stay, today)
    expect((await hold(C))(stay)).toBeNull()
    await db.reservationCapture.update({ where, data: { recomputeStatus: 'FAILED' } })
    expect((await hold(A))(stay)).toBe('再計算の再試行待ち')
    await db.reservationCapture.update({ where, data: { recomputeStatus: 'SUCCEEDED' } })
    expect((await hold(A))(stay, new Date(0))).toBe('最新予約が未反映')
    expect((await hold(A))(stay, new Date())).toBeNull()
    await db.reservationCapture.updateMany({ where: { hotelId: A }, data: { capturedAt: new Date(Date.now() - 31 * 3600000) } })
    expect((await hold(A))(stay)).toBe('予約取得から30時間超')
    expect((await hold(B))(stay)).toBeNull()
  })

  it('同月の2日照会は部分更新と古い取得の遅着後も日別の最新ランクを返す', async () => {
    const path = '/api/v1/integrations/imports/site-controller-rates'
    const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 16))
    const second = addUtcDays(first, 1)
    const rows = [{ date: iso(first), rankCode: 'AA' }, { date: iso(second), rankCode: 'BR' }]
    const send = (runId: string, age: number, entries: typeof rows) => post(path, {
      runId, source: 'TL_LINCOLN', capturedAt: new Date(Date.now() - age).toISOString(), rateGroupCode: 'BASE',
      roomTypeCode: '', stayFrom: iso(first), stayTo: entries.length === 2 ? iso(second) : iso(first), complete: true, rows: entries,
    })
    expect((await send('two-days', 5000, [...rows].reverse())).status).toBe(200)
    expect((await send('first-new', 1000, [{ date: iso(first), rankCode: 'BR' }])).status).toBe(200)
    expect((await send('late-old', 10000, rows.map(row => ({ ...row, rankCode: 'BQ' })))).status).toBe(200)
    const { dailyChat } = await import('../services/dailyChat.js')
    const answer = await dailyChat(A, `${first.getUTCFullYear()}年${first.getUTCMonth()+1}月16日と17日の現在ランクは？`, today)
    for (const date of [first, second]) expect(answer).toContain(iso(date) + '　TL現在ランク BR')
    expect(answer).not.toContain('BQ')
  })

  it('90日超の予約も80段階の自施設料金表で計算し、画面とチャットで照合できる', async () => {
    const far = addUtcDays(today, 120)
    await db.priceRank.createMany({ data: Array.from({ length: 80 }, (_, index) => ({
      tenantId: A, hotelId: A, rank: index + 1, label: 'TEST' + (index + 1), price1P: 10000 + index * 100, price2P: 20000 + index * 100,
    })) })
    const data = capture('four-months', [{ ...r(48), checkInDate: iso(far) }], { stayFrom: iso(today), stayTo: iso(far) })
    expect((await post(base, data)).status).toBe(200)
    expect((await commit('four-months')).body.data.status).toBe('APPLIED')
    expect((await processCaptureRecomputations()).some(j => j.hotelId === A && j.ok)).toBe(true)
    const rec = await db.aiPriceRecommendation.findFirstOrThrow({ where: { hotelId: A, date: far } })
    expect(rec.recommendedRank).toBeGreaterThan(0)
    expect(rec.recommendedRank).toBeLessThanOrEqual(80)
    expect(rec.recommendedPrice).toBe(10000 + (rec.recommendedRank! - 1) * 100)
    expect(rec.predictedOccupancy).toBeGreaterThanOrEqual(0.96)
    const { dailyChat } = await import('../services/dailyChat.js')
    const reply = await dailyChat(A, `${far.getUTCFullYear()}年${far.getUTCMonth()+1}月${far.getUTCDate()}日の予約と推奨ランクは？`, today)
    expect(reply).toContain('予約 48室、残室 2室')
    expect(reply).toContain('推奨ランク TEST' + rec.recommendedRank + '（')
    const { ruleBasedForecaster } = await import('../services/forecast/ruleBasedForecaster.js')
    for (const [rooms, reason] of [[3, '予約が販売可能室数を超過'], [50, '販売可能室数なし']] as const) {
      const closure = await db.roomClosure.create({ data: { tenantId: A, hotelId: A, startDate: far, endDate: far, rooms } })
      try {
        const [result] = await ruleBasedForecaster.forecast({ hotelId: A, startDate: far, endDate: far })
        expect(result).toMatchObject({ recommendedRank: null, recommendedPrice: null })
        const held = await dailyChat(A, iso(far).replace('-', '年').replace('-', '月') + '日の推奨ランクは？', today)
        expect(held).toContain('保留（' + reason + '）')
      } finally { await db.roomClosure.delete({ where: { id: closure.id } }) }
    }
  })
  it('DGAPの変更0件の確定でも、その日時点の予約推移を残す', async () => {
    const hotelId = 'dgap-empty-hotel'
    const h = { tenantId: A, hotelId }
    await db.hotel.create({ data: { id: hotelId, tenantId: A, name: hotelId, totalRooms: 20 } })
    await db.roomType.create({ data: { ...h, code: 'TWN', name: 'ツイン', count: 20, capacity: 2 } })
    const key = 'rsk_' + randomBytes(32).toString('base64url')
    await db.integrationKey.create({ data: { ...h, name: 'dgap-empty', keyPrefix: key.slice(0, 12), keyHash: createHash('sha256').update(key).digest('hex') } })
    const format = 'DGAP_V12'
    const date = (offset: number) => iso(addUtcDays(today, offset))
    const stayDate = date(10)
    const first = { operation: 'NEW', recordedOn: date(-1), reservationCode: 'R-STABLE', stayDate,
      roomTypeCode: 'TWN', rooms: 1, guests: 2, roomRevenueNet: 20000, mealRevenueNet: 0, reservationRoute: '個人' }
    const body = (runId: string, rows: object[], capturedAt: string) => ({ hotelId, format, runId, capturedAt,
      stayFrom: date(1), stayTo: date(40), chunkIndex: 0, expectedChunks: 1, rows })
    const finish = (runId: string, expectedRows: number) => post(base + '/commit', { hotelId, format, runId, expectedRows, complete: true }, key)
    config.DGAP_SETTINGS.push({ ...h, individualPricing: true, emails: [], nightlyRoutes: { '個人': 'INDIVIDUAL' } })
    try {
      expect((await post(base, body('stable-initial', [first], date(-1) + 'T02:00:00Z'), key)).status).toBe(200)
      expect((await finish('stable-initial', 1)).status).toBe(200)
      expect((await post(base, body('stable-empty', [], new Date().toISOString()), key)).status).toBe(200)
      expect((await finish('stable-empty', 0)).status).toBe(200)
      const points = await db.bookingCurveData.findMany({ where: { hotelId, stayDate: new Date(stayDate) }, orderBy: { daysBefore: 'desc' } })
      expect(points.map((p) => [p.daysBefore, p.roomsBooked])).toEqual([[11, 1], [10, 1]])
    } finally {
      config.DGAP_SETTINGS = config.DGAP_SETTINGS.filter((s) => s.hotelId !== hotelId)
    }
  })

  it('v2.0は施設・経路・税・連番を検査し、再送と取消で二重計上しない', async () => {
    const hotelId = 'dgap-v20-test'
    const h = { tenantId: A, hotelId }
    await db.hotel.create({ data: { id: hotelId, tenantId: A, name: hotelId, totalRooms: 20 } })
    await db.roomType.create({ data: { ...h, code: 'TWN', name: 'ツイン', count: 20, capacity: 4 } })
    const key = 'rsk_' + randomBytes(32).toString('base64url')
    await db.integrationKey.create({ data: { ...h, name: 'v20', keyPrefix: key.slice(0, 12), keyHash: createHash('sha256').update(key).digest('hex') } })
    const format = 'DGAP_V20'
    const date = (offset: number) => iso(addUtcDays(today, offset))
    const charge = { chargeSeq:1, unitPrice:11000, guests:2, roomGross:11000, roomTax:1000, mealGross:0, mealTax:0 }
    const row = { operation:'NEW', recordedOn:date(-2), reservationCode:'V20', stayDate:date(10),
      checkInDate:date(9), stayNightNo:2, roomTypeCode:'TWN', rooms:1, reservationRoute:'個人 - OTA - 国内',
      charges:[charge,{...charge,chargeSeq:2,unitPrice:0,roomGross:0,roomTax:0,mealGross:2200,mealTax:200}] }
    const send = (runId:string, data:object) => post(base,{hotelId,format,runId,capturedAt:runId==='cancel'?new Date().toISOString():date(-1)+'T01:00:00Z',
      stayFrom:date(1),stayTo:date(40),chunkIndex:0,expectedChunks:1,rows:[data]},key)
    const finish = (runId:string) => post(base+'/commit',{hotelId,format,runId,expectedRows:1,complete:true},key)
    expect((await send('disabled',row)).status).toBe(409)
    const mapping = {path:['個人','OTA','国内'],channelCode:'001/02/03',segmentKey:'FIT'}
    config.DGAP_SETTINGS.push({...h,individualPricing:true,emails:[],reservationFormat:format,channelMode:'TAP_V14',
      channelCodes:['001','001/02','001/02/03','001/02/04'],channelSegments:{'001':'INDIVIDUAL'},nightlyRoutes:{FIT:'INDIVIDUAL'},routeMap:[mapping]})
    try {
      for (const invalid of [{stayNightNo:1},{rooms:2},{reservationRoute:'個人-別-国内'},
        {charges:[charge,charge]},{charges:[{...charge,roomTax:12000}]}]) {
        expect((await send('bad',{...row,...invalid})).status).toBe(400)
      }
      expect((await send('first',row)).status).toBe(200)
      mapping.channelCode = '001/02/04'
      expect((await finish('first')).status).toBe(409)
      mapping.channelCode = '001/02/03'
      expect((await finish('first')).status).toBe(200)
      expect((await finish('first')).status).toBe(200)
      const records = await db.dgapMovement.findMany({where:h})
      expect(records).toHaveLength(1)
      expect(records[0]).toMatchObject({guests:2,rooms:1,segment:'INDIVIDUAL'})
      expect(Number(records[0].roomRevenueNet)).toBe(10000)
      expect(Number(records[0].mealRevenueNet)).toBe(2000)
      expect((await send('cancel',{...row,operation:'CANCEL',recordedOn:date(-1)})).status).toBe(200)
      expect((await finish('cancel')).status).toBe(200)
      const sum = await db.dgapMovement.aggregate({where:h,_sum:{rooms:true,roomRevenueNet:true}})
      expect(sum._sum.rooms).toBe(0)
      expect(Number(sum._sum.roomRevenueNet)).toBe(0)
      expect(await db.dgapCancellation.count({where:h})).toBe(1)
    } finally {
      config.DGAP_SETTINGS = config.DGAP_SETTINGS.filter(s=>s.hotelId!==hotelId)
    }
  })

  it('初期残高から翌日差分、取消、再送、復活まで個人・団体・未分類と経路を分けて保存する', async () => {
    const hotelId = 'dgap-opening-balance'
    const scope = { tenantId: A, hotelId }
    await db.hotel.create({ data: { tenantId: A, id: hotelId, name: hotelId, totalRooms: 20 } })
    await db.roomType.create({ data: { ...scope, code: 'TWN', name: 'TWN', count: 20, capacity: 2 } })
    const key = 'rsk_' + randomBytes(32).toString('base64url')
    await db.integrationKey.create({ data: { ...scope, name: 'test', keyPrefix: key.slice(0, 12), keyHash: createHash('sha256').update(key).digest('hex') } })
    const format = 'DGAP_V12'
    const date = (n: number) => iso(addUtcDays(today, n))
    const stayDate = date(8)
    const hotel = { ...scope, reservationFormat: 'DGAP_V12' as const, individualPricing: true, emails: [],
      nightlyRoutes: { FIT: 'INDIVIDUAL' as const, AGT: 'GROUP' as const }, channelCodes: ['P01', 'P02'] }
    config.DGAP_SETTINGS.push(hotel)
    const stage = (runId: string, offset: number, rows: object[]) => post(base, {
      hotelId, format, runId, capturedAt: date(offset) + 'T02:00:00Z', stayFrom: date(1), stayTo: date(30),
      chunkIndex: 0, expectedChunks: 1, rows: rows.map(row => ({ ...row, recordedOn: date(offset) })),
    }, key)
    const finish = (runId: string, expectedRows = 1) => post(base + '/commit', { hotelId, format, runId, expectedRows, complete: true }, key)
    const apply = async (runId: string, offset: number, rows: object[]) => {
      expect((await stage(runId, offset, rows)).status).toBe(200)
      expect((await finish(runId, rows.length)).body.data.status).toBe('APPLIED')
    }
    const active = () => db.reservation.findMany({ where: { ...scope, cancelledDate: null }, orderBy: { revenue: 'asc' },
      select: { rooms: true, revenue: true, segment: true, individualConfirmed: true, channel: true } })
    const a = { operation: 'NEW', reservationCode: 'A001', stayDate, roomTypeCode: 'TWN', rooms: 2, guests: 4,
      roomRevenueNet: 40000, mealRevenueNet: 0, reservationRoute: 'FIT', channelCode: 'P01' }
    const b = { ...a, reservationCode: 'B001', reservationRoute: 'AGT', rooms: 1, guests: 2, roomRevenueNet: 10000 }
    const c = { ...b, reservationCode: 'C001', reservationRoute: '', roomRevenueNet: 12000, channelCode: undefined }
    const summary = () => loadSegmentAdr({ id: hotelId, tenantId: A, compCountsAsSold: true }, new Date(stayDate), new Date(date(9)))
    const group = { rooms: 1, revenue: 10000, segment: 'GROUP', individualConfirmed: false, channel: 'P01' }
    const unknown = { rooms: 1, revenue: 12000, segment: 'INDIVIDUAL', individualConfirmed: false, channel: null }
    const changed = { rooms: 1, revenue: 24000, segment: 'INDIVIDUAL', individualConfirmed: true, channel: 'P02' }
    try {
      expect((await stage('future-booking', -6, [{ ...a, bookedDate: date(-5) }])).status).toBe(400)
      await apply('opening', -6, [{ ...a, bookedDate: date(-35) }, { ...b, bookedDate: date(-24) }, c])
      expect((await stage('rewrite-booking', -5, [{ ...a, operation: 'CHANGE', bookedDate: date(-10) }])).status).toBe(400)
      expect(await active()).toEqual([group, unknown, { ...changed, rooms: 2, revenue: 40000, channel: 'P01' }])
      expect(await summary()).toMatchObject({
        total: { roomNights: 4, roomRevenue: 62000, adr: 15500 },
        individual: { roomNights: 2, roomRevenue: 40000, adr: 20000 },
        group: { roomNights: 1, adr: 10000 }, unknownRoomNights: 1,
      })
      await apply('adjust', -5, [{ ...a, operation: 'CHANGE', rooms: 1, guests: 2, roomRevenueNet: 24000, channelCode: 'P02' }])
      expect(await active()).toEqual([group, unknown, changed])
      expect(await summary()).toMatchObject({ total: { roomNights: 3, roomRevenue: 46000, adr: 15333 }, individual: { adr: 24000 } })
      await apply('void', -3, [{ ...b, operation: 'CANCEL', rooms: -1, guests: -2, roomRevenueNet: -10000 }])
      expect(await active()).toEqual([unknown, changed])
      expect((await finish('void')).body.data.duplicate).toBe(true)
      expect(await active()).toEqual([unknown, changed])
      expect(await db.dgapCancellation.count({ where: scope })).toBe(1)
      expect(await summary()).toMatchObject({ total: { roomNights: 2, roomRevenue: 36000, adr: 18000 }, group: { adr: null } })
      await apply('reopen', -2, [{ ...b, operation: 'REINSTATE' }])
      expect(await active()).toEqual([group, unknown, changed])
      expect((await stage('late', -4, [{ ...a, operation: 'CHANGE' }])).status).toBe(200)
      expect((await finish('late')).status).toBe(409)
      expect(await active()).toEqual([group, unknown, changed])
      expect(await db.dgapRevision.count({ where: { ...scope, runId: 'opening' } })).toBe(3)
      const bookings = await db.reservation.findMany({ where: scope, orderBy: { revenue: 'asc' }, select: { bookedDate: true } })
      expect(bookings.map(r => iso(r.bookedDate))).toEqual([date(-24), date(-6), date(-35)])
      expect((await db.dgapCancellation.findFirstOrThrow({ where: scope })).bookedDate).toEqual(new Date(date(-24)))
      const total = await db.dgapMovement.aggregate({ where: scope, _sum: { rooms: true, roomRevenueNet: true } })
      expect(total._sum).toEqual({ rooms: 3, roomRevenueNet: 46000n })
      // 復活した泊の再取消も確定でき、同じ日の別の変更を巻き添えにしない
      await apply('void-again', -1, [
        { ...b, operation: 'CANCEL', rooms: -1, guests: -2, roomRevenueNet: -10000 },
        { ...a, operation: 'CHANGE', rooms: 1, guests: 2, roomRevenueNet: 26000, channelCode: 'P02' },
      ])
      expect(await active()).toEqual([unknown, { ...changed, revenue: 26000 }])
      expect(await db.dgapCancellation.count({ where: scope })).toBe(2)
    } finally {
      config.DGAP_SETTINGS = config.DGAP_SETTINGS.filter(s => s.hotelId !== hotelId)
    }
  })

  it('DGAP v1.2 は宿泊日単位で振替・差額・取消を確定し、再送や別施設を混ぜない', async () => {
    const scope = { tenantId: A }
    const id = 'dgap-v12-hotel'
    const hotelId = id
    const h = { ...scope, hotelId }
    await db.hotel.create({ data: { id, tenantId: A, name: id, totalRooms: 80 } })
    for (const code of ['TWN', 'DLX']) await db.roomType.create({ data: { ...h, code, name: code, count: 40, capacity: 2 } })
    const retiredType = await db.roomType.create({ data: { ...h, code: 'RET', name: 'RET', count: 10, capacity: 2, isActive: false } })
    const key = 'rsk_' + randomBytes(32).toString('base64url')
    await db.integrationKey.create({ data: { ...h, name: 'dgap', keyPrefix: key.slice(0,12), keyHash: createHash('sha256').update(key).digest('hex') } })
    const format = 'DGAP_V12'
    const date = (offset: number) => iso(addUtcDays(today, offset))
    const first = { operation: 'NEW', recordedOn: date(-10), reservationCode: 'R001', stayDate: date(10),
      roomTypeCode: 'TWN', rooms: 1, guests: 2, roomRevenueNet: 20000, mealRevenueNet: 4000, reservationRoute: '個人' }
    const second = { ...first, stayDate: date(11), reservationRoute: '未対応' }
    const change = { ...first, operation: 'CHANGE', recordedOn: date(-6), roomTypeCode: 'DLX', roomRevenueNet: 28000 }
    const meal = { ...change, recordedOn: date(-3), mealRevenueNet: 6000 }
    const cancel = { ...meal, recordedOn: date(-1), operation: 'CANCEL', rooms: -1, guests: -2, roomRevenueNet: -28000, mealRevenueNet: -6000 }
    // 当日分は JST の日付が変わった直後でも未来時刻にならないよう、実際の送信時刻を使う
    const body = (runId: string, rows: object[], offset: number) => ({ hotelId, format, runId, capturedAt: offset === 0 ? new Date().toISOString() : date(offset)+'T02:00:00Z',
      stayFrom: date(1), stayTo: date(40), chunkIndex: 0, expectedChunks: 1, rows })
    const finish = (runId: string, expectedRows = 1) => post(base+'/commit', { hotelId, format, runId, expectedRows, complete: true },key)
    const stage = (runId: string, rows: object[], offset: number) => post(base, body(runId,rows,offset),key)
    expect((await post(base,body('other',[first],-10),keyA)).status).toBe(403)
    expect((await stage('disabled',[first],-10)).status).toBe(409)
    config.DGAP_SETTINGS.push({ ...h, individualPricing: true, emails: [], nightlyRoutes: { '個人':'INDIVIDUAL','団体':'GROUP' } })
    try {
      const plan = config.DGAP_SETTINGS.at(-1)!
      plan.channelCodes = ['OTA01']
      expect((await stage('bad-channel',[{ ...first, channelCode: 'Unregistered' }],-10)).status).toBe(400)
      expect(await db.reservationCapture.count({where:{...h,runId:'bad-channel'}})).toBe(0)
      expect((await stage('pii',[{ ...first, guestName:'no' }],-10)).status).toBe(400)
      expect((await stage('bad-sign',[{ ...first, operation:'CANCEL' }],-10)).status).toBe(400)
      expect((await stage('orphan',[change],-6)).status).toBe(200)
      expect((await finish('orphan')).status).toBe(409)
      expect((await stage('initial',[first,second],-10)).status).toBe(200)
      expect((await finish('initial')).status).toBe(409)
      const initial = await finish('initial',2)
      expect(initial.status,JSON.stringify(initial.body)).toBe(200)
      expect(await db.reservation.count({where:{...h,individualConfirmed:true}})).toBe(1)
      expect((await stage('transfer',[change],-6)).status).toBe(200)
      const commits = await Promise.all([finish('transfer'),finish('transfer')])
      expect(commits.map(x=>x.body.data.duplicate).sort()).toEqual([false,true])
      expect((await stage('meal',[meal],-3)).status).toBe(200)
      expect((await finish('meal')).body.data.movements).toBe(1)
      expect((await stage('stale',[first],-9)).status).toBe(200)
      expect((await finish('stale')).status).toBe(409)
      expect((await stage('reject',[{...cancel,mealRevenueNet:-4000}],-1)).status).toBe(200)
      expect((await finish('reject')).status).toBe(409)
      expect(await db.dgapCancellation.count({where:h})).toBe(0)
      expect((await stage('cancel',[cancel],-1)).status).toBe(200)
      const result = await finish('cancel')
      expect(result.status,JSON.stringify(result.body)).toBe(200)
      expect((await finish('cancel')).body.data.duplicate).toBe(true)
      const where = { ...h,stayDate:new Date(first.stayDate) }
      const legs = await db.dgapMovement.findMany({where,orderBy:{recordedOn:'asc'}})
      expect(legs).toHaveLength(5)
      expect(legs[3]).toMatchObject({ rooms:0, guests:0, roomRevenueNet:0n, mealRevenueNet:2000n })
      const totals = await db.dgapMovement.groupBy({where,by:['roomTypeCode'],_sum:{rooms:true,guests:true,roomRevenueNet:true,mealRevenueNet:true}})
      expect(totals).toHaveLength(2)
      for(const t of totals) expect(t._sum).toEqual({rooms:0,guests:0,roomRevenueNet:0n,mealRevenueNet:0n})
      expect(await db.dgapCancellation.findMany({where})).toMatchObject([{bookedDate:new Date(first.recordedOn),roomRevenueNet:28000n,mealRevenueNet:6000n}])
      expect(await db.reservation.count({where:{...h,cancelledDate:null}})).toBe(1)
      expect(await db.reservation.findFirst({where:{...h,checkInDate:where.stayDate}})).toMatchObject({bookedDate:new Date(first.recordedOn),cancelledDate:new Date(cancel.recordedOn),revenue:28000})
      const fresh = { ...first, reservationCode:'SAME-DAY', recordedOn:date(0) }
      const inverse = { ...fresh, operation:'CANCEL', rooms:-1, guests:-2, roomRevenueNet:-20000, mealRevenueNet:-4000 }
      const transfer = { ...meal, recordedOn:date(0), stayDate:second.stayDate, reservationRoute:'団体', groupType:'一般' }
      const reversal = { ...cancel, recordedOn:date(0), stayDate:second.stayDate, reservationRoute:'団体' }
      const sameStage = await stage('same',[fresh,inverse,transfer,reversal],0)
      expect(sameStage.status, JSON.stringify(sameStage.body)).toBe(200)
      expect((await finish('same',4)).body.data).toMatchObject({changedNights:1,movements:3,cancellations:1})
      expect(await db.dgapRevision.count({ where: { ...h,reservationCode:'SAME-DAY' } })).toBe(0)
      expect(await db.dgapCancellation.findFirst({where:{...h,stayDate:new Date(second.stayDate)}})).toMatchObject({segment:'GROUP',roomRevenueNet:28000n})
      const report = (target: string) => request(app).get('/api/v1/dashboard/dgap/rm')
        .set('Authorization','Bearer '+token).query({hotelId:target,recordedOn:cancel.recordedOn})
      expect((await report(B)).status).toBe(403)
      const rm = await report(hotelId)
      expect(rm.status,JSON.stringify(rm.body)).toBe(200)
      expect(rm.body.data.movements).toMatchObject([{roomRevenueNet:'-28000',mealRevenueNet:'-6000',rooms:-1,segment:'INDIVIDUAL'}])
      expect(rm.body.data.cancellations).toMatchObject([{roomRevenueNet:'28000',mealRevenueNet:'6000',rooms:1}])
      plan.reservationFormat = 'DGAP_V12'
      plan.channelMode = 'TAP_V14'
      plan.channelCodes = ['001', '001/AB', '001/AB/002', '002', '003']
      plan.channelUsage = { '002':'HOUSE_USE', '003':'COMP' }
      const restore = { ...meal, operation: 'REINSTATE', recordedOn: date(0), channelCode: '001 / AB / 002' }
      expect((await stage('missing-path',[{...restore, channelCode: undefined}],0)).status).toBe(400)
      expect((await stage('wrong-path',[{...restore, channelCode: '001/AB/003'}],0)).status).toBe(400)
      expect((await stage('restore',[restore],0)).status).toBe(200)
      plan.channelCodes.splice(2,1)
      expect((await finish('restore')).status).toBe(400)
      plan.channelCodes.push('001/AB/002')
      expect((await finish('restore')).status).toBe(200)
      expect((await finish('restore')).body.data.duplicate).toBe(true)
      expect(await db.reservation.findFirstOrThrow({where:{...h,checkInDate:where.stayDate}})).toMatchObject({channel: '001/AB/002', cancelledDate:null, revenue:28000, bookedDate:new Date(first.recordedOn)})
      expect((await db.dgapMovement.aggregate({where,_sum:{roomRevenueNet:true,rooms:true}}))._sum).toMatchObject({rooms:1, roomRevenueNet:28000n})
      expect(await db.dgapCancellation.count({where})).toBe(1)
      const retired = { ...first, channelCode: '002', reservationCode: 'RET-1', roomTypeCode: 'RET', recordedOn: date(0) }
      const comp = { ...retired, reservationCode:'COMP1', channelCode:'003', roomRevenueNet:0 }
      const retiredStage = await stage('retired',[retired,comp],0)
      expect(retiredStage.status, JSON.stringify(retiredStage.body)).toBe(200)
      const retiredCommit = await finish('retired',2)
      expect(retiredCommit.status, JSON.stringify(retiredCommit.body)).toBe(200)
      const special = await db.reservation.findMany({ where: { ...h, roomTypeId: retiredType.id, checkInDate: new Date(retired.stayDate) } })
      expect(special.map(r => r.usage).sort()).toEqual(['COMP','HOUSE_USE'])
      config.DGAP_SETTINGS.pop()
      expect((await post(base,{...body('full',[],0),format:'FULL'},key)).status).toBe(200)
      expect((await post(base+'/commit',{hotelId,runId:'full',expectedRows:0,complete:true},key)).status).toBe(409)
    } finally { config.DGAP_SETTINGS = config.DGAP_SETTINGS.filter(s=>s.hotelId!==id) }
  })

})
