import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { addUtcDays, todayJst } from '../lib/date.js'
import type { CompetitorRateSource } from '../services/competitorRates/types.js'

// 競合価格の定期取得（#9 段階B）の統合テスト。実際のサイトには繋がず、テスト用の取得元を差し込む。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス cftest）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'cftest'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`

describeIntegration('競合価格の定期取得（#9 段階B）', () => {
  let prisma: PrismaClient
  let fetchCompetitorRatesForHotel: typeof import('../services/competitorRates/fetchService.js').fetchCompetitorRatesForHotel
  let runCompetitorPricesJob: typeof import('../services/competitorRates/job.js').runCompetitorPricesJob
  const today = todayJst()
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  let competitorA = ''

  const rakuten: CompetitorRateSource = {
    key: 'rakuten',
    fetch: async (_target, dates) => [
      { stayDate: dates[0], price1P: 12000, price2P: 20000, price3P: null, soldOut: false },
      { stayDate: dates[1], price1P: 99999, price2P: null, price3P: null, soldOut: true }, // 満室なら料金は捨てる
    ],
  }
  const brokenJalan: CompetitorRateSource = {
    key: 'jalan',
    fetch: async () => {
      throw new Error('ページの構造が変わりました')
    },
  }

  beforeAll(async () => {
    prisma = new PrismaClient()
    ;({ fetchCompetitorRatesForHotel } = await import('../services/competitorRates/fetchService.js'))
    ;({ runCompetitorPricesJob } = await import('../services/competitorRates/job.js'))
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: TENANT } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: HOTEL, totalRooms: 10 } })
    const a = await prisma.competitor.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '競合A',
        otaUrls: { rakuten: 'https://example.com/a', jalan: 'https://example.com/a-j' },
      },
    })
    competitorA = a.id
    // URL が無い競合は取得しない
    await prisma.competitor.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: '競合B', otaUrls: {} } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('成功した取得元は観測値と代表値を保存し、失敗した取得元は実行記録に理由を残す', async () => {
    const results = await fetchCompetitorRatesForHotel(HOTEL, [rakuten, brokenJalan])
    expect(results.map((r) => [r.source, r.status, r.observations])).toEqual([
      ['rakuten', 'succeeded', 2],
      ['jalan', 'failed', 0],
    ])
    expect(results[1]).toMatchObject({ consecutiveFailure: false, errorMessage: '競合A: ページの構造が変わりました' })

    const rows = await prisma.competitorPriceData.findMany({ where: { competitorId: competitorA }, orderBy: { date: 'asc' } })
    expect(rows.map((r) => [r.date.toISOString().slice(0, 10), r.price1P, r.soldOut, r.dataSource])).toEqual([
      [iso(today), 12000, false, 'rakuten'],
      [iso(addUtcDays(today, 1)), null, true, 'rakuten'],
    ])
    const runs = await prisma.competitorFetchRun.findMany({ where: { hotelId: HOTEL }, orderBy: { source: 'asc' } })
    expect(runs.map((r) => [r.source, r.status, r.observations])).toEqual([
      ['jalan', 'failed', 0],
      ['rakuten', 'succeeded', 2],
    ])
  })

  it('同じ取得元が2回続けて失敗したら連続失敗として知らせる', async () => {
    const results = await fetchCompetitorRatesForHotel(HOTEL, [brokenJalan])
    expect(results[0]).toMatchObject({ status: 'failed', consecutiveFailure: true })
  })

  it('代表値が閾値以上動いたら、競合ごとに1件のアラートにまとめて知らせる（#9 段階C）', async () => {
    const cheaper: CompetitorRateSource = {
      key: 'rakuten',
      fetch: async (_target, dates) => [
        { stayDate: dates[0], price1P: 10000, price2P: 18000, price3P: null, soldOut: false }, // 12000 → 10000（-17%）
        { stayDate: dates[1], price1P: 9000, price2P: null, price3P: null, soldOut: false }, // 満室から販売再開は知らせない
      ],
    }
    const [first] = await fetchCompetitorRatesForHotel(HOTEL, [cheaper])
    expect(first).toMatchObject({ status: 'succeeded', alerts: 1 })

    const alerts = await prisma.alert.findMany({ where: { hotelId: HOTEL, ruleKey: { startsWith: 'COMPETITOR_PRICE_MOVE:' } } })
    expect(alerts).toHaveLength(1)
    expect(alerts[0]).toMatchObject({ level: 4, severity: 'YELLOW', linkTab: 'pricing', status: 'OPEN' })
    expect(alerts[0].title).toBe('競合「競合A」の価格が動きました（値下げ1日）')
    expect(alerts[0].message).toContain('¥12,000→¥10,000（-17%）')

    // 同じ値の再取得では知らせない
    const [second] = await fetchCompetitorRatesForHotel(HOTEL, [cheaper])
    expect(second.alerts).toBe(0)
  })

  it('取得状況は取得元ごとに最後の実行・最後の成功・連続失敗の回数を返す（#9 段階C）', async () => {
    const { getCompetitorFetchStatusService } = await import('../services/competitorRates/statusService.js')
    const status = await getCompetitorFetchStatusService(HOTEL, [rakuten])
    const bySource = new Map(status.map((s) => [s.source, s]))
    expect(bySource.get('rakuten')).toMatchObject({
      automated: true,
      competitorsWithUrl: 1,
      consecutiveFailures: 0,
      lastRun: { status: 'succeeded' },
    })
    expect(bySource.get('rakuten')?.lastSucceededAt).not.toBeNull()
    expect(bySource.get('jalan')).toMatchObject({
      automated: false,
      competitorsWithUrl: 1,
      consecutiveFailures: 2,
      lastSucceededAt: null,
      lastRun: { status: 'failed', errorMessage: '競合A: ページの構造が変わりました' },
    })
  })

  it('サイトに止められた兆候で失敗したら、休止の時間はその取得元を呼ばない（D-13）', async () => {
    const { SiteBlockedError } = await import('../services/competitorRates/crawler/pageSignals.js')
    let calls = 0
    // 本物の取得元と実行記録が混ざらないよう、テスト専用のキーにする
    const blocked: CompetitorRateSource = {
      key: 'official',
      fetch: async (target) => {
        calls++
        throw new SiteBlockedError(target.url, 'CAPTCHA')
      },
    }
    await prisma.competitor.updateMany({ where: { id: competitorA }, data: { otaUrls: { rakuten: 'https://example.com/a', official: 'https://example.com/a-o' } } })
    const first = await fetchCompetitorRatesForHotel(HOTEL, [blocked])
    expect(first[0]).toMatchObject({ status: 'failed' })
    expect(first[0].errorMessage).toMatch(/^BLOCKED: /)
    // 長時間かかった取得でも、休止は開始時刻ではなくブロックに気づいて失敗した時刻から数える
    const run = await prisma.competitorFetchRun.findFirstOrThrow({ where: { hotelId: HOTEL, source: 'official', status: 'failed' } })
    await prisma.competitorFetchRun.update({
      where: { id: run.id },
      data: { startedAt: new Date(Date.now() - 25 * 3600_000), finishedAt: new Date(Date.now() - 3600_000) },
    })
    const second = await fetchCompetitorRatesForHotel(HOTEL, [blocked])
    expect(second[0]).toMatchObject({ status: 'skipped' })
    expect(calls).toBe(1)
    // 休止の時間を過ぎたら呼ぶ
    const later = new Date(Date.now() + 25 * 3600_000)
    await fetchCompetitorRatesForHotel(HOTEL, [blocked], later)
    expect(calls).toBe(2)
    await prisma.competitorFetchRun.deleteMany({ where: { source: 'official', hotelId: HOTEL } })
  })

  it('1社だけ失敗しても、他社の結果は保存して失敗した競合を記録に残す（古く取った競合から順に取る）', async () => {
    const extra = await prisma.competitor.create({
      data: { tenantId: TENANT, hotelId: HOTEL, name: '競合C', otaUrls: { official: 'https://example.com/c-o' } },
    })
    await prisma.competitor.updateMany({ where: { id: competitorA }, data: { otaUrls: { official: 'https://example.com/a-o' } } })
    const order: string[] = []
    const partial: CompetitorRateSource = {
      key: 'official',
      fetch: async (target, dates) => {
        order.push(target.competitorName)
        if (target.competitorName === '競合A') throw new Error('ページの構造が変わりました')
        return [{ stayDate: dates[0], price1P: 15000, price2P: null, price3P: null, soldOut: false }]
      },
    }
    const [result] = await fetchCompetitorRatesForHotel(HOTEL, [partial])
    expect(result).toMatchObject({ status: 'succeeded', observations: 1 })
    expect(result.errorMessage).toContain('競合A')
    const saved = await prisma.competitorRateObservation.count({ where: { competitorId: extra.id, source: 'official' } })
    expect(saved).toBe(1)
    // 次の回は、まだ1度も取れていない競合A を先に取る
    order.length = 0
    await fetchCompetitorRatesForHotel(HOTEL, [partial])
    expect(order[0]).toBe('競合A')
    await prisma.competitorFetchRun.deleteMany({ where: { source: 'official', hotelId: HOTEL } })
  })

  it('空応答や対象外の日付を満室・成功として保存しない', async () => {
    await prisma.competitor.update({ where: { id: competitorA }, data: { otaUrls: { official: 'https://example.com/a-o' } } })
    const before = await prisma.competitorRateObservation.count({ where: { competitorId: competitorA } })
    for (const rates of [[], [{ stayDate: '1900-01-01', price1P: 5000, price2P: null, price3P: null, soldOut: false }]]) {
      const [result] = await fetchCompetitorRatesForHotel(HOTEL, [{ key: 'official', fetch: async () => rates }])
      expect(result).toMatchObject({ status: 'failed', observations: 0 })
    }
    expect(await prisma.competitorRateObservation.count({ where: { competitorId: competitorA } })).toBe(before)
  })

  it('同じ取得元の取得が動いている間は2件目を始めない', async () => {
    await prisma.competitor.updateMany({ where: { id: competitorA }, data: { otaUrls: { rakuten: 'https://example.com/a-race' } } })
    await prisma.competitorFetchRun.deleteMany({ where: { hotelId: HOTEL, source: 'rakuten' } })
    let startFetching!: () => void
    let finishFetching!: () => void
    const started = new Promise<void>((resolve) => { startFetching = resolve })
    const finish = new Promise<void>((resolve) => { finishFetching = resolve })
    let calls = 0
    const slow: CompetitorRateSource = {
      key: 'rakuten',
      fetch: async (_target, dates) => {
        calls++
        startFetching()
        await finish
        return [{ stayDate: dates[0], price1P: 15000, price2P: null, price3P: null, soldOut: false }]
      },
    }

    const firstPromise = fetchCompetitorRatesForHotel(HOTEL, [slow])
    await started
    const second = await fetchCompetitorRatesForHotel(HOTEL, [slow])
    expect(second[0]).toMatchObject({ status: 'skipped', observations: 0 })
    expect(second[0].errorMessage).toContain('既に動いています')
    expect(calls).toBe(1)
    finishFetching()
    const first = await firstPromise
    expect(first[0]).toMatchObject({ status: 'succeeded', observations: 1 })
    expect(await prisma.competitorFetchRun.count({ where: { hotelId: HOTEL, source: 'rakuten' } })).toBe(1)
  })

  it('running のまま古い取得は失敗に戻して再取得できる', async () => {
    const now = new Date()
    const stale = await prisma.competitorFetchRun.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        source: 'rakuten',
        status: 'running',
        startedAt: new Date(now.getTime() - 3 * 3_600_000),
      },
    })
    const fast: CompetitorRateSource = {
      key: 'rakuten',
      fetch: async (_target, dates) => [{ stayDate: dates[0], price1P: 15000, price2P: null, price3P: null, soldOut: false }],
    }
    const [result] = await fetchCompetitorRatesForHotel(HOTEL, [fast], now)
    expect(result).toMatchObject({ status: 'succeeded' })
    const staleAfter = await prisma.competitorFetchRun.findUniqueOrThrow({ where: { id: stale.id } })
    expect(staleAfter.status).toBe('failed')
    expect(staleAfter.errorMessage).toContain('中断')
    await prisma.competitorFetchRun.deleteMany({ where: { hotelId: HOTEL, source: 'rakuten' } })
  })

  it('保持期間を過ぎた実行記録だけを消し、観測値は runId を外して残す', async () => {
    const now = new Date('2026-12-08T00:00:00Z')
    const oldRun = await prisma.competitorFetchRun.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        source: 'purge-test',
        status: 'succeeded',
        startedAt: new Date(now.getTime() - 401 * 86_400_000),
        finishedAt: new Date(now.getTime() - 401 * 86_400_000 + 1000),
      },
    })
    const recentRun = await prisma.competitorFetchRun.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        source: 'purge-test',
        status: 'succeeded',
        startedAt: new Date(now.getTime() - 86_400_000),
        finishedAt: new Date(now.getTime() - 86_400_000 + 1000),
      },
    })
    const observation = await prisma.competitorRateObservation.create({
      data: {
        tenantId: TENANT,
        competitorId: competitorA,
        stayDate: today,
        source: 'purge-test',
        price1P: 12000,
        observedAt: oldRun.startedAt,
        runId: oldRun.id,
      },
    })

    const { purgeOldCompetitorFetchRunsService } = await import('../services/competitorRates/fetchService.js')
    const expiredBefore = await prisma.competitorFetchRun.count({
      where: { startedAt: { lt: new Date(now.getTime() - 400 * 86_400_000) } },
    })
    await expect(purgeOldCompetitorFetchRunsService(now)).resolves.toEqual({ deleted: expiredBefore })
    expect(await prisma.competitorFetchRun.findUnique({ where: { id: oldRun.id } })).toBeNull()
    expect(await prisma.competitorFetchRun.findUnique({ where: { id: recentRun.id } })).not.toBeNull()
    expect(await prisma.competitorRateObservation.findUniqueOrThrow({ where: { id: observation.id } })).toMatchObject({ runId: null })
    await prisma.competitorRateObservation.deleteMany({ where: { id: observation.id } })
    await prisma.competitorFetchRun.deleteMany({ where: { id: recentRun.id } })
  })

  it('保持期間を過ぎた観測値だけを消し、新しい観測値は残す', async () => {
    const now = new Date('2026-12-08T00:00:00Z')
    const oldObservation = await prisma.competitorRateObservation.create({
      data: {
        tenantId: TENANT,
        competitorId: competitorA,
        stayDate: today,
        source: 'purge-test',
        price1P: 12000,
        observedAt: new Date(now.getTime() - 31 * 86_400_000),
      },
    })
    const recentObservation = await prisma.competitorRateObservation.create({
      data: {
        tenantId: TENANT,
        competitorId: competitorA,
        stayDate: today,
        source: 'purge-test',
        price1P: 13000,
        observedAt: new Date(now.getTime() - 86_400_000),
      },
    })

    const { purgeOldCompetitorRateObservationsService } = await import('../services/competitorRates/fetchService.js')
    const expiredBefore = await prisma.competitorRateObservation.count({
      where: { observedAt: { lt: new Date(now.getTime() - 30 * 86_400_000) } },
    })
    await expect(purgeOldCompetitorRateObservationsService(now)).resolves.toEqual({ deleted: expiredBefore })
    expect(await prisma.competitorRateObservation.findUnique({ where: { id: oldObservation.id } })).toBeNull()
    expect(await prisma.competitorRateObservation.findUnique({ where: { id: recentObservation.id } })).not.toBeNull()
    await prisma.competitorRateObservation.deleteMany({ where: { id: recentObservation.id } })
  })

  // ジョブ全体（全ホテルが対象）は、他のテナントのデータに実行記録を作らないよう、取得元が空の場合だけを確かめる
  it('取得元が登録されていなければ何もしない', async () => {
    expect(await runCompetitorPricesJob([])).toEqual({ succeeded: 0, failed: 0 })
  })
})
