import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import type { MessagesClient } from '../services/externalSignals/agent/collect.js'

// AI チャット（D-13）の統合テスト。Claude API には繋がず、偽のクライアントで答えの組み立てを確かめる。
// HTTP では入力の検証・テナント分離・キー未設定の 503 を確かめる。DATABASE_URL が無ければスキップ（プレフィクス chtest）

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'chtest'
const TENANT_A = `${PREFIX}-tenant-a`
const TENANT_B = `${PREFIX}-tenant-b`
const HOTEL_A = `${PREFIX}-hotel-a`
const HOTEL_B = `${PREFIX}-hotel-b`
const PASSWORD = 'Test1234'

describeIntegration('AI チャット（D-13）', () => {
  let app: Express
  let prisma: PrismaClient
  let answerChat: typeof import('../services/aiChat.js').answerChat
  let buildChatFocusFacts: typeof import('../services/aiComments/chatFacts.js').buildChatFocusFacts
  let operatorToken = ''

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({ where: { OR: [{ tenantId: { in: [TENANT_A, TENANT_B] } }, { userId: { in: users.map((u) => u.id) } }] } })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { in: [TENANT_A, TENANT_B] } } })
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    ;({ answerChat } = await import('../services/aiChat.js'))
    ;({ buildChatFocusFacts } = await import('../services/aiComments/chatFacts.js'))
    prisma = new PrismaClient()
    await cleanup()
    for (const [tenantId, hotelId] of [
      [TENANT_A, HOTEL_A],
      [TENANT_B, HOTEL_B],
    ] as const) {
      await prisma.tenant.create({ data: { id: tenantId, code: tenantId, name: tenantId } })
      await prisma.hotel.create({ data: { id: hotelId, tenantId, name: `チャットテストホテル ${hotelId}`, totalRooms: 50 } })
    }
    await prisma.user.create({
      data: { email: `${PREFIX}-operator@example.com`, password: await bcrypt.hash(PASSWORD, 10), name: 'チャットテスト', role: 'OPERATOR', tenantId: TENANT_A, hotelId: HOTEL_A },
    })
    const res = await request(app).post('/api/v1/auth/login').send({ email: `${PREFIX}-operator@example.com`, password: PASSWORD })
    operatorToken = res.body.data.tokens.accessToken
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  const post = (body: object) => request(app).post('/api/v1/chat').set('Authorization', `Bearer ${operatorToken}`).send(body)

  it('ホテルの事実の束をシステムプロンプトに入れ、会話をそのまま渡して答えを返す', async () => {
    const calls: Array<{ system: Array<{ text: string; cache_control?: unknown }>; messages: unknown[] }> = []
    const client: MessagesClient = {
      create: (async (params: (typeof calls)[number]) => {
        calls.push(params)
        return { model: 'claude-opus-5-5', stop_reason: 'end_turn', content: [{ type: 'text', text: '今月の予算はまだ登録されていません。' }], usage: { input_tokens: 1, output_tokens: 1 } }
      }) as unknown as MessagesClient['create'],
    }
    const messages = [
      { role: 'user' as const, content: 'こんにちは' },
      { role: 'assistant' as const, content: 'ご質問をどうぞ' },
      { role: 'user' as const, content: '今月の予算は？' },
    ]
    const result = await answerChat(client, { hotelId: HOTEL_A, messages })
    expect(result.reply).toBe('今月の予算はまだ登録されていません。')
    expect(calls[0].messages).toEqual(messages)
    expect(calls[0].system[1].text).toContain(`チャットテストホテル ${HOTEL_A}`)
    expect(calls[0].system[1].cache_control).toEqual({ type: 'ephemeral' })
  })

  it('質問の日付の前後の、予約室数・残室・ピックアップ・推奨料金・団体・販売停止を材料に足す', async () => {
    const today = new Date(Date.UTC(2026, 11, 10))
    const stay = new Date(Date.UTC(2026, 11, 20))
    const base = { tenantId: TENANT_A, hotelId: HOTEL_A }
    await prisma.bookingCurveData.createMany({
      data: [
        { ...base, stayDate: stay, daysBefore: 10, roomsBooked: 30 },
        { ...base, stayDate: stay, daysBefore: 17, roomsBooked: 22 },
      ],
    })
    await prisma.aiPriceRecommendation.create({
      data: { ...base, date: stay, predictedOccupancy: 0.9, predictedAdr: 21000.4, recommendedRank: 12, recommendedPrice: 24000, demandLevel: 'B', confidence: 0.7 },
    })
    await prisma.groupBooking.create({ data: { ...base, name: '修学旅行A', groupType: '修学旅行', stayStartDate: stay, stayEndDate: new Date(stay.getTime() + 86_400_000), rooms: 8 } })
    await prisma.roomClosure.create({ data: { ...base, startDate: stay, endDate: stay, rooms: 2 } })

    const calls: Array<{ system: Array<{ text: string; cache_control?: unknown }> }> = []
    const client: MessagesClient = {
      create: (async (params: (typeof calls)[number]) => {
        calls.push(params)
        return { model: 'm', stop_reason: 'end_turn', content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }
      }) as unknown as MessagesClient['create'],
    }
    await answerChat(client, { hotelId: HOTEL_A, messages: [{ role: 'user', content: '12/20の残室は？' }], context: { tab: 'プライシング', year: 2027, month: 1 } }, today)
    const focusBlock = calls[0].system[2]
    expect(focusBlock.cache_control).toBeUndefined()
    const json = JSON.parse(focusBlock.text.match(/<focus>\n([\s\S]*)\n<\/focus>/)![1])
    expect(json.period).toBe('2026-12-17〜2026-12-23')
    const day = json.days.find((d: { date: string }) => d.date === '2026-12-20')
    expect(day).toMatchObject({
      weekday: '日',
      sellableRooms: 48,
      closedRooms: 2,
      onBooksRooms: 30,
      remainingRooms: 18,
      pickup7Days: 8,
      ai: { predictedOccupancyPct: 90, predictedAdr: 21000, recommendedRank: 12, recommendedPrice: 24000, demandLevel: 'B', confidencePct: 70 },
      groups: [{ name: '修学旅行A', rooms: 8 }],
    })
    expect(json.days.find((d: { date: string }) => d.date === '2026-12-21')?.groups).toEqual([])
    expect(focusBlock.text).toContain('利用者がいま開いている画面: プライシング（2027年1月）')
    expect(json.dataAsOf.forecastComputedAt).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
  })

  it('部屋タイプ明細の外部キー用の親行だけでは実績として材料に入れない', async () => {
    const day = new Date('2026-12-01T00:00:00Z')
    await prisma.dailyData.create({ data: { tenantId: TENANT_A, hotelId: HOTEL_A, date: day } })
    await prisma.dailyData.create({ data: { tenantId: TENANT_A, hotelId: HOTEL_A, date: new Date('2026-11-15T00:00:00Z') } })

    const facts = await buildChatFocusFacts(HOTEL_A, 50, { from: day, to: day, reason: 'テスト' }, new Date('2026-12-10T00:00:00Z'))
    expect(facts.days.find((d) => d.date === '2026-12-01')?.actual).toBeNull()
    expect(facts.previousMonth).toBeNull()
  })

  it('前月の稼働率は実績のある日の販売可能室数だけで出す', async () => {
    const today = new Date('2026-12-10T00:00:00Z')
    const focusDay = new Date('2026-12-01T00:00:00Z')
    await prisma.dailyData.create({
      data: {
        tenantId: TENANT_A,
        hotelId: HOTEL_A,
        date: new Date('2026-11-16T00:00:00Z'),
        soldRooms: 20,
        totalRevenue: 200_000,
        availableRooms: 40,
      },
    })

    const facts = await buildChatFocusFacts(HOTEL_A, 50, { from: focusDay, to: focusDay, reason: 'テスト' }, today)
    expect(facts.previousMonth).toMatchObject({ soldRooms: 20, occupancyPct: 50, adr: 10_000, revenue: 200_000 })
  })

  it('画面の月（context）を検証する', async () => {
    expect((await post({ hotelId: HOTEL_A, messages: [{ role: 'user', content: 'x' }], context: { month: 13 } })).status).toBe(400)
    expect((await post({ hotelId: HOTEL_A, messages: [{ role: 'user', content: 'x' }], context: { other: 1 } })).status).toBe(400)
  })

  it('入力を検証し、ほかのテナントのホテルには答えない', async () => {
    expect((await post({ hotelId: HOTEL_A, messages: [] })).status).toBe(400)
    expect((await post({ hotelId: HOTEL_A, messages: [{ role: 'assistant', content: 'x' }] })).status).toBe(400)
    expect((await post({ hotelId: HOTEL_A, messages: [{ role: 'user', content: 'x'.repeat(2001) }] })).status).toBe(400)
    expect((await post({ hotelId: HOTEL_B, messages: [{ role: 'user', content: '予算は？' }] })).status).toBe(403)
    expect((await request(app).post('/api/v1/chat').send({ hotelId: HOTEL_A, messages: [{ role: 'user', content: 'x' }] })).status).toBe(401)
  })

  it.skipIf(Boolean(process.env.ANTHROPIC_API_KEY))('Claude API のキーが無ければ 503 で、使えないことを伝える', async () => {
    const res = await post({ hotelId: HOTEL_A, messages: [{ role: 'user', content: '予算は？' }] })
    expect(res.status).toBe(503)
    expect(res.body).toMatchObject({ success: false })
    expect(res.body.error).toContain('AI チャットは使えません')
    for (const content of ['今日の予約と残室', '明日の残室と推奨ランク']) {
      expect(res.body.error).toContain(content)
      const lookup = await post({ hotelId: HOTEL_A, messages: [{ role: 'user', content }] })
      expect(lookup.status).toBe(200)
      expect(lookup.body.data.reply).toContain('データベース照会')
    }
  })
})
