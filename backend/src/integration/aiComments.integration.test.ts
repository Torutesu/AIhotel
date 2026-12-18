import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { addUtcDays, todayJst } from '../lib/date.js'
import type { MessagesClient } from '../services/externalSignals/agent/collect.js'

// AI 解説の生成（D-13）の統合テスト。Claude API には繋がず、決まった提出を返す偽のクライアントを使う。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス actest）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'actest'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`
const STALE_HOTEL = `${PREFIX}-stale-hotel`

describeIntegration('AI 解説の生成（D-13）', () => {
  let prisma: PrismaClient
  let generateAiCommentsForHotel: typeof import('../services/aiComments/generate.js').generateAiCommentsForHotel
  let buildHotelFacts: typeof import('../services/aiComments/facts.js').buildHotelFacts
  let analysis: typeof import('../services/aiComments/analysis.js')
  const today = todayJst()

  const submission = {
    dashboardSummary: '【当月】予算比 95.0% の見込みです。\n【先々】来月は予算に届いています。',
    pricingProposals: [
      { level: 'high', text: '12/5（金）はイベントで需要が高いため、ランクの引き上げを検討してください。' },
      { level: 'low', text: '平日の稼働は予算どおりです。' },
    ],
    externalOutlook: '【総合見通し】イベントが需要を押し上げます。\n【注意事項】特になし。\n【推奨アクション】価格の幅を確かめてください。',
  }

  function fakeClient(input: unknown, calls: Array<{ messages: Array<{ content: string }> }> = []): MessagesClient {
    return {
      create: (async (params: { messages: Array<{ content: string }> }) => {
        calls.push(params)
        return {
          model: 'claude-opus-5-5',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 't', name: 'submit_comments', input }],
          usage: { input_tokens: 1, output_tokens: 1 },
        }
      }) as unknown as MessagesClient['create'],
    }
  }

  beforeAll(async () => {
    prisma = new PrismaClient()
    ;({ generateAiCommentsForHotel } = await import('../services/aiComments/generate.js'))
    ;({ buildHotelFacts } = await import('../services/aiComments/facts.js'))
    analysis = await import('../services/aiComments/analysis.js')
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: TENANT } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: 'テストホテル', totalRooms: 100 } })
    await prisma.hotel.create({ data: { id: STALE_HOTEL, tenantId: TENANT, name: '取り込みの止まったホテル', totalRooms: 50 } })
    await prisma.bookingCurveData.create({
      data: { tenantId: TENANT, hotelId: STALE_HOTEL, stayDate: addUtcDays(today, 5), daysBefore: 5, roomsBooked: 4, capturedAt: addUtcDays(today, -5) },
    })
    await prisma.monthlyBudget.create({
      data: { tenantId: TENANT, hotelId: HOTEL, year: today.getUTCFullYear(), month: today.getUTCMonth() + 1, budgetRevenue: 10_000_000 },
    })
    await prisma.monthlyLandingSimulation.create({
      data: { tenantId: TENANT, hotelId: HOTEL, year: today.getUTCFullYear(), month: today.getUTCMonth() + 1, projectedRevenue: 9_500_000, projectedOccupancy: 0.78 },
    })
    await prisma.alert.create({
      data: { tenantId: TENANT, hotelId: HOTEL, severity: 'YELLOW', level: 4, title: '予約の入りが遅い', message: '前年の88%です' },
    })
    await prisma.event.create({
      data: { tenantId: TENANT, hotelId: HOTEL, name: '大型コンサート', type: 'concert', startDate: addUtcDays(today, 10), endDate: addUtcDays(today, 10), expectedImpact: 'high' },
    })
    await prisma.aiPriceRecommendation.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        date: addUtcDays(today, 10),
        predictedOccupancy: 0.92,
        recommendedRank: 30,
        demandLevel: 'A',
        rationale: { adjustments: [{ key: 'event', impact: 0.15 }], dayType: { name: '平日A型', model: 'adr' } },
      },
    })
    // 当月の予約明細（分析インサイトの材料）
    const monthStart = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))
    await prisma.reservation.createMany({
      data: [
        { tenantId: TENANT, hotelId: HOTEL, bookedDate: addUtcDays(monthStart, -40), checkInDate: monthStart, nights: 1, rooms: 2, guests: 4, revenue: 30_000 },
        { tenantId: TENANT, hotelId: HOTEL, bookedDate: addUtcDays(monthStart, -2), checkInDate: monthStart, nights: 1, rooms: 1, guests: 1, revenue: 9_000 },
      ],
    })
    // 30日より古い解説（消える）
    await prisma.aiComment.create({
      data: { tenantId: TENANT, hotelId: HOTEL, section: 'dashboard-summary', content: '古い', generatedAt: addUtcDays(new Date(), -40) },
    })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('事実の束に予算の達成率・アラート・イベント・30日の推奨と補正を入れる', async () => {
    const facts = await buildHotelFacts(HOTEL, today)
    expect(facts.months[0]).toMatchObject({ budgetRevenue: 10_000_000, projectedRevenue: 9_500_000, achievementPct: 95 })
    expect(facts.alerts[0]).toMatchObject({ level: 4, title: '予約の入りが遅い' })
    expect(facts.events[0]).toMatchObject({ name: '大型コンサート', impact: 'high', source: 'manual' })
    const day = facts.next30Days.find((d) => d.predictedOccupancyPct === 92)
    expect(day?.drivers).toContain('イベント +15pt')
    expect(day?.dayType).toBe('平日A型')
  })

  it('事実の束にデータの古さを入れ、取り込みが新しいホテルでは入れない（#144）', async () => {
    const fresh = await buildHotelFacts(HOTEL, today)
    expect(fresh.staleData).toBeNull()

    const stale = await buildHotelFacts(STALE_HOTEL, today)
    expect(stale.staleData).toMatchObject({ bookingAgeDays: 5, staleBooking: true, staleActuals: false, latestActualDate: null })
    expect(stale.staleData?.latestBookingDate).toBe(addUtcDays(today, -5).toISOString().slice(0, 10))
    expect(stale.staleData?.reasons[0]).toContain('予約の取り込みが 5 日前で止まっています')

    const staleAnalysis = await analysis.buildAnalysisFacts(STALE_HOTEL, today.getUTCFullYear(), today.getUTCMonth() + 1, today)
    expect(staleAnalysis.staleData?.staleBooking).toBe(true)
  })

  it('3つのセクションを保存し、価格の提案は JSON の配列。古い解説は消す', async () => {
    const calls: Array<{ messages: Array<{ content: string }> }> = []
    await generateAiCommentsForHotel(fakeClient(submission, calls), HOTEL, today)
    expect(calls[0].messages[0].content).toContain('<facts>')
    const rows = await prisma.aiComment.findMany({ where: { hotelId: HOTEL }, orderBy: { section: 'asc' } })
    expect(rows.map((r) => r.section)).toEqual(['dashboard-summary', 'external-outlook', 'pricing'])
    expect(rows.every((r) => r.modelVersion === 'claude-opus-5-5')).toBe(true)
    expect(JSON.parse(rows.find((r) => r.section === 'pricing')!.content)).toEqual(submission.pricingProposals)
    expect(rows.some((r) => r.content === '古い')).toBe(false)
  })

  it('同じ日に作り直しても同じセクションは増えず、同時実行でも1組だけ残る', async () => {
    const updated = { ...submission, dashboardSummary: '【当月】更新後の解説です。\n【先々】更新後の見通しです。' }
    await Promise.all(Array.from({ length: 4 }, () => generateAiCommentsForHotel(fakeClient(updated), HOTEL, today)))
    const rows = await prisma.aiComment.findMany({
      where: { hotelId: HOTEL, section: { in: ['dashboard-summary', 'external-outlook', 'pricing'] } },
    })
    expect(rows).toHaveLength(3)
    expect(rows.find((r) => r.section === 'dashboard-summary')?.content).toBe(updated.dashboardSummary)
  })

  it('古い生成があとから終わっても新しい同日の生成を上書きしない', async () => {
    const businessDay = todayJst()
    const newer = new Date(businessDay.getTime() + 14 * 3_600_000)
    const older = new Date(newer.getTime() - 1_000)
    await prisma.aiComment.create({
      data: { tenantId: TENANT, hotelId: HOTEL, section: 'dashboard-summary', content: '新しい生成結果', generatedAt: newer },
    })

    try {
      await generateAiCommentsForHotel(fakeClient(submission), HOTEL, today, older)

      expect(await prisma.aiComment.count({ where: { hotelId: HOTEL, content: '新しい生成結果' } })).toBe(1)
    } finally {
      await prisma.aiComment.deleteMany({
        where: { hotelId: HOTEL, OR: [{ content: '新しい生成結果' }, { generatedAt: older }] },
      })
    }
  })

  it('同じ開始時刻の生成が先に保存されていれば、あとから終わった生成は上書きしない', async () => {
    const businessDay = todayJst()
    const same = new Date(businessDay.getTime() + 14 * 3_600_000)
    const tieSubmission = { ...submission, dashboardSummary: '【当月】同時刻の後勝ち確認です。\n【先々】同時刻の後勝ち確認です。' }
    await prisma.aiComment.create({
      data: { tenantId: TENANT, hotelId: HOTEL, section: 'dashboard-summary', content: '同じ開始時刻で先に保存された生成結果', generatedAt: same },
    })

    try {
      await generateAiCommentsForHotel(fakeClient(tieSubmission), HOTEL, today, same)

      expect(await prisma.aiComment.count({ where: { hotelId: HOTEL, content: '同じ開始時刻で先に保存された生成結果' } })).toBe(1)
      expect(await prisma.aiComment.count({ where: { hotelId: HOTEL, content: tieSubmission.dashboardSummary } })).toBe(0)
    } finally {
      await prisma.aiComment.deleteMany({
        where: {
          hotelId: HOTEL,
          OR: [{ content: { in: ['同じ開始時刻で先に保存された生成結果', tieSubmission.dashboardSummary] } }, { generatedAt: same }],
        },
      })
    }
  })

  it('形の違う提出は保存しない', async () => {
    const before = await prisma.aiComment.count({ where: { hotelId: HOTEL } })
    await expect(generateAiCommentsForHotel(fakeClient({ dashboardSummary: '', pricingProposals: [], externalOutlook: 'x' }), HOTEL, today)).rejects.toThrow('形が想定と違います')
    expect(await prisma.aiComment.count({ where: { hotelId: HOTEL } })).toBe(before)
  })

  it('同じ日かは UTC の暦日ではなく JST の日の境界で見る', async () => {
    const businessDay = todayJst()
    // 前のテストの実時刻が固定の15時を過ぎていても、新しい生成の保護に当たらないようにする。
    await prisma.aiComment.deleteMany({ where: { tenantId: TENANT, hotelId: HOTEL } })
    // JST の同じ日の午前1時（UTC では前日16時）。UTC の暦日で見ると前日になる
    const earlySameDay = new Date(businessDay.getTime() - 8 * 3_600_000)
    await prisma.aiComment.create({
      data: { tenantId: TENANT, hotelId: HOTEL, section: 'dashboard-summary', content: 'JSTでは同じ日の早朝', generatedAt: earlySameDay },
    })
    const now = new Date(businessDay.getTime() + 6 * 3_600_000)
    await generateAiCommentsForHotel(fakeClient(submission), HOTEL, today, now)
    expect(await prisma.aiComment.count({ where: { hotelId: HOTEL, content: 'JSTでは同じ日の早朝' } })).toBe(0)
    expect(
      await prisma.aiComment.count({
        where: { hotelId: HOTEL, section: { in: ['dashboard-summary', 'external-outlook', 'pricing'] } },
      })
    ).toBe(3)
  })

  it('分析インサイト: 当月の集計を材料にし、切り口ごとに1件の JSON を保存する', async () => {
    await prisma.aiComment.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        section: 'dashboard-summary',
        content: '保持期間を過ぎたAIコメント',
        generatedAt: new Date(Date.now() - 31 * 86_400_000),
      },
    })
    const facts = await analysis.buildAnalysisFacts(HOTEL, today.getUTCFullYear(), today.getUTCMonth() + 1, today)
    expect(facts.guestCounts.map((g) => g.segment)).toEqual(expect.arrayContaining(['1名', '2名']))
    expect(facts.leadTimes.length).toBeGreaterThan(0)
    const calls: Array<{ messages: Array<{ content: string }> }> = []
    const client: MessagesClient = {
      create: (async (params: { messages: Array<{ content: string }> }) => {
        calls.push(params)
        return {
          model: 'claude-opus-5-5',
          stop_reason: 'tool_use',
          content: [
            {
              type: 'tool_use',
              id: 't',
              name: 'submit_insights',
              input: {
                segments: [
                  { segment: '利用人数', text: '2名利用が販売室数の多くを占めます。' },
                  { segment: '利用人数', text: '重複' },
                ],
                composition: ['需要構成のコメントです。'],
                leadTime: ['31日以上前の予約が中心です。'],
              },
            },
          ],
          usage: { input_tokens: 1, output_tokens: 1 },
        }
      }) as unknown as MessagesClient['create'],
    }
    expect(await analysis.generateAnalysisInsightsForHotel(client, HOTEL, today)).toBe(true)
    expect(await analysis.generateAnalysisInsightsForHotel(client, HOTEL, today)).toBe(true)
    expect(calls[0].messages[0].content).toContain('guestCounts')
    expect(await prisma.aiComment.count({ where: { hotelId: HOTEL, section: 'analysis-insights' } })).toBe(1)
    expect(await prisma.aiComment.count({ where: { hotelId: HOTEL, content: '保持期間を過ぎたAIコメント' } })).toBe(0)
    const row = await prisma.aiComment.findFirstOrThrow({ where: { hotelId: HOTEL, section: 'analysis-insights' } })
    const content = JSON.parse(row.content)
    expect(content).toMatchObject({ year: today.getUTCFullYear(), month: today.getUTCMonth() + 1, composition: ['需要構成のコメントです。'] })
    expect(content.segments).toEqual([{ segment: '利用人数', text: '2名利用が販売室数の多くを占めます。' }])
  })

  it('分析インサイト: 材料が無ければ呼び出さない', () => {
    expect(
      analysis.hasAnalysisFacts({ hotelName: 'x', month: 'x', today: 'x', channels: [], roomTypes: [], guestCounts: [], leadTimes: [], dayTypes: [], staleData: null }),
    ).toBe(false)
  })
})
