import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { addUtcDays, todayJst } from '../lib/date.js'
import { ruleBasedForecaster } from '../services/forecast/ruleBasedForecaster.js'
import { resolvePriceBounds } from '../services/forecast/strategyWeighting.js'
import { loadDayTypeModel } from '../services/dayTypeService.js'

// 需要予測・推奨価格の統合テスト（#76 / #77 / #90）。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス ftest）で検証する。
//
// 観点ごとに推奨ランクが大きく離れるようにデータを置く:
// - 料金ランク 1〜10（1名料金 = ランク × 5,000円）
// - 過去28日の実績: 稼働率 0.5（→ 稼働率観点はおおむねランク5）、ADR 47,000円（→ 最も近い 45,000円のランク9。1名料金と一致させないため端数をずらす）
// - 対象期間の競合価格: 10,000円（→ 競合観点はランク2）

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'ftest'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`
const PASSWORD = 'Test1234'
const MANAGER_EMAIL = `${PREFIX}-manager@example.com`
const FORECAST_DAYS = 7
// 重みの効き方だけを見るため、前回推奨からの変動幅・ヒステリシス（#17）と日のタイプによる重みの寄せ（2026-10）は切る
const NO_GUARDRAILS = { maxDailyRankChange: null, hysteresisRanks: 0, minRank: null, maxRank: null, competitorOffsetPct: 0, dayModelAdjust: false }

describeIntegration('需要予測と推奨価格（#76 / #77 / #90）', () => {
  let app: Express
  let prisma: PrismaClient
  let token = ''
  const today = todayJst()
  const endDate = addUtcDays(today, FORECAST_DAYS - 1)

  async function cleanup() {
    const users = await prisma.user.findMany({
      where: { email: { startsWith: PREFIX } },
      select: { id: true },
    })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: TENANT }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
  }

  async function setWeights(
    weightOccupancy: number,
    weightAdr: number,
    weightCompetitor: number,
    extra: Record<string, unknown> = {}
  ) {
    const res = await request(app)
      .put('/api/v1/pricing/strategy')
      .set('Authorization', `Bearer ${token}`)
      // 重みの効き方だけを見るため、前回推奨からの変動幅・ヒステリシス（#17）は切る
      .send({ hotelId: HOTEL, weightOccupancy, weightAdr, weightCompetitor, ...NO_GUARDRAILS, ...extra })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
  }

  async function recomputeAndReadRanks(): Promise<number[]> {
    const res = await request(app)
      .post('/api/v1/pricing/recompute')
      .set('Authorization', `Bearer ${token}`)
      .send({
        hotelId: HOTEL,
        startDate: today.toISOString().slice(0, 10),
        endDate: endDate.toISOString().slice(0, 10),
      })
    expect(res.status, JSON.stringify(res.body)).toBe(200)

    const rows = await prisma.aiPriceRecommendation.findMany({
      where: { hotelId: HOTEL, roomTypeId: null },
      orderBy: { date: 'asc' },
    })
    expect(rows).toHaveLength(FORECAST_DAYS)
    return rows.map((r) => r.recommendedRank as number)
  }

  async function readPredictedOccupancy(): Promise<number[]> {
    const rows = await prisma.aiPriceRecommendation.findMany({
      where: { hotelId: HOTEL, roomTypeId: null },
      orderBy: { date: 'asc' },
      select: { predictedOccupancy: true },
    })
    return rows.map((r) => r.predictedOccupancy as number)
  }

  beforeAll(async () => {
    const appModule = await import('../app.js')
    app = appModule.app as unknown as Express
    prisma = new PrismaClient()

    await cleanup()

    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '予測テストテナント' } })
    await prisma.hotel.create({
      data: { id: HOTEL, tenantId: TENANT, name: '予測テストホテル', totalRooms: 100 },
    })
    await prisma.user.create({
      data: {
        email: MANAGER_EMAIL,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '予測テストマネージャー',
        role: 'MANAGER',
        tenantId: TENANT,
        hotelId: HOTEL,
      },
    })

    await prisma.priceRank.createMany({
      data: Array.from({ length: 10 }, (_, i) => ({
        tenantId: TENANT,
        hotelId: HOTEL,
        rank: i + 1,
        label: `R${String(i + 1).padStart(2, '0')}`,
        price1P: (i + 1) * 5_000,
        price2P: (i + 1) * 9_000,
      })),
    })

    await prisma.dailyData.createMany({
      data: Array.from({ length: 28 }, (_, i) => ({
        tenantId: TENANT,
        hotelId: HOTEL,
        date: addUtcDays(today, -(i + 1)),
        occupancy: 0.5,
        adr: 47_000,
        soldRooms: 50,
        totalRevenue: 50 * 47_000,
      })),
    })

    const active = await prisma.competitor.create({
      data: { tenantId: TENANT, hotelId: HOTEL, name: '有効な競合' },
    })
    await prisma.competitorPriceData.createMany({
      data: Array.from({ length: FORECAST_DAYS }, (_, i) => ({
        tenantId: TENANT,
        competitorId: active.id,
        date: addUtcDays(today, i),
        price1P: 10_000,
        dataSource: 'manual',
      })),
    })

    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: MANAGER_EMAIL, password: PASSWORD })
    expect(res.status).toBe(200)
    token = res.body.data.tokens.accessToken
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('DGAPの個人向け提案は団体と未確認を除外し、全体実績で代用しない', async () => {
    const { config } = await import('../lib/config.js')
    config.DGAP_SETTINGS.push({ tenantId: TENANT, hotelId: HOTEL, individualPricing: true, emails: [] })
    const range = { hotelId: HOTEL, startDate: today, endDate: today }
    const base = { tenantId: TENANT, hotelId: HOTEL, bookedDate: today, checkInDate: today, nights: 1, rooms: 10, revenue: 100000 }
    try {
      expect((await ruleBasedForecaster.forecast(range))[0].recommendedRank).toBeNull()
      await prisma.reservation.create({ data: { ...base, segment: 'INDIVIDUAL', individualConfirmed: true } })
      const before = (await ruleBasedForecaster.forecast(range))[0]
      expect(before.recommendedRank).not.toBeNull()
      await prisma.reservation.createMany({ data: [
        { ...base, segment: 'GROUP', rooms: 80, revenue: 8000000 },
        { ...base, segment: 'INDIVIDUAL', individualConfirmed: false },
      ] })
      const after = (await ruleBasedForecaster.forecast(range))[0]
      expect(after.recommendedRank).toBe(before.recommendedRank)
      expect(after.modelVersion).toContain('individual')
    } finally {
      config.DGAP_SETTINGS.pop()
      await prisma.reservation.deleteMany({ where: { hotelId: HOTEL, checkInDate: today } })
    }
  })

  it('日のタイプの実績稼働率は販売可能室数ではなく客室数で出す', async () => {
    await prisma.dailyData.updateMany({ where: { hotelId: HOTEL }, data: { occupancy: 1, availableRooms: 50 } })
    try {
      const model = await loadDayTypeModel(HOTEL, today, prisma)
      const weekday = model.types.find((t) => t.category === 'weekday')
      expect(weekday?.avgOccupancy).toBe(0.5)
      expect(weekday?.model).toBe('occupancy')
    } finally {
      await prisma.dailyData.updateMany({ where: { hotelId: HOTEL }, data: { occupancy: 0.5, availableRooms: null } })
    }
  })

  describe('価格戦略の重み（#76）', () => {
    it('まだ保存していないホテルは 404 ではなく既定値（稼働率100%）を返す', async () => {
      const res = await request(app)
        .get('/api/v1/pricing/strategy')
        .query({ hotelId: HOTEL })
        .set('Authorization', `Bearer ${token}`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data).toMatchObject({ id: null, weightOccupancy: 100, weightAdr: 0, weightCompetitor: 0 })
    })

    it('個人ADRを人数別料金へ写すとき、全館の平均利用人数を変えても個人ランクを変えない', async () => {
      const { config } = await import('../lib/config.js')
      await setWeights(0, 100, 0)
      const scope = { hotelId: HOTEL, tenantId: TENANT }
      config.DGAP_SETTINGS.push({ ...scope, individualPricing: true, emails: [] })
      try {
        const base = { ...scope, nights: 1, bookedDate: addUtcDays(today, -10),
          rooms: 1, guests: 2, revenue: 45000, segment: 'INDIVIDUAL' as const, individualConfirmed: true }
        await prisma.reservation.createMany({data: [today, addUtcDays(today, -7)].map(checkInDate => ({...base, checkInDate}))})
        for (const guests of [50, 100]) {
          await prisma.dailyData.updateMany({where: scope, data: { guests }})
          const [day] = await ruleBasedForecaster.forecast({ hotelId: HOTEL, startDate: today, endDate: today })
          expect(day.recommendedRank).toBe(5)
        }
      } finally {
        config.DGAP_SETTINGS.pop()
        await prisma.reservation.deleteMany({where: scope})
        await prisma.dailyData.updateMany({where: scope, data: {guests: null}})
      }
    })

    it('重みを変えると推奨ランクが変わる', async () => {
      await setWeights(100, 0, 0)
      const byOccupancy = await recomputeAndReadRanks()

      await setWeights(0, 100, 0)
      const byAdr = await recomputeAndReadRanks()

      await setWeights(0, 0, 100)
      const byCompetitor = await recomputeAndReadRanks()

      // ADR観点はすべての日でランク9、競合観点はランク2
      expect(byAdr.every((r) => r === 9)).toBe(true)
      expect(byCompetitor.every((r) => r === 2)).toBe(true)
      // 稼働率観点はそのどちらとも異なる
      expect(byOccupancy.every((r) => r !== 9 && r !== 2)).toBe(true)
    })

    it('競合価格が無い日は競合の重みを残りの観点へ按分する（ランクが下がらない）', async () => {
      await prisma.competitorPriceData.deleteMany({ where: { tenantId: TENANT } })
      try {
        await setWeights(0, 50, 50)
        const ranks = await recomputeAndReadRanks()
        expect(ranks.every((r) => r === 9)).toBe(true)
      } finally {
        const competitor = await prisma.competitor.findFirstOrThrow({
          where: { hotelId: HOTEL, isActive: true },
        })
        await prisma.competitorPriceData.createMany({
          data: Array.from({ length: FORECAST_DAYS }, (_, i) => ({
            tenantId: TENANT,
            competitorId: competitor.id,
            date: addUtcDays(today, i),
            price1P: 10_000,
            dataSource: 'manual',
          })),
        })
      }
    })

    it('日のタイプの優先モデルで日ごとに重みを寄せ、推奨理由に型とモデルが残る（切ると初期値の重みのまま — 2026-10）', async () => {
      // 過去28日はどの日も稼働50% → 平日A型・週末A型とも平均50%の「稼働優先」。ADR 100% の重みから 20 ポイントが稼働へ寄る
      // 年末年始などは過去28日に特日の実績が無く型が決まらないので、対象期間を平日に指定して暦に左右されないようにする
      const plainDays = Array.from({ length: FORECAST_DAYS }, (_, i) => addUtcDays(today, i))
      await prisma.dayClassOverride.createMany({
        data: plainDays.map((date) => ({ tenantId: TENANT, hotelId: HOTEL, date, dayClass: 'WEEKDAY' as const })),
      })
      await setWeights(0, 100, 0, { dayModelAdjust: true })
      const adjusted = await recomputeAndReadRanks()
      const rows = await prisma.aiPriceRecommendation.findMany({ where: { hotelId: HOTEL, roomTypeId: null }, orderBy: { date: 'asc' } })
      for (const row of rows) {
        const rationale = row.rationale as { dayType?: { name: string; model: string }; factors: Array<{ key: string; weight: number }> }
        expect(rationale.dayType?.name).toMatch(/^(平日|週末|特日)A型$/)
        expect(rationale.dayType?.model).toBe('occupancy')
        expect(rationale.factors.find((f) => f.key === 'occupancy')?.weight).toBe(20)
      }
      // 稼働率観点（ランク9 ではない）が混ざるので、ADR だけのランク9 から動く
      expect(adjusted.some((r) => r !== 9)).toBe(true)

      await setWeights(0, 100, 0, { dayModelAdjust: false })
      expect((await recomputeAndReadRanks()).every((r) => r === 9)).toBe(true)

      await prisma.dayClassOverride.deleteMany({ where: { hotelId: HOTEL } })
    })

    it('日単位のシミュレーション用にデータを1回読んでモデルごとに出した推奨は、モデルごとに予測を動かした結果と同じ', async () => {
      await setWeights(40, 40, 20, { dayModelAdjust: true })
      const range = { hotelId: HOTEL, startDate: today, endDate }
      const models = [undefined, 'occupancy', 'balanced', 'adr'] as const
      const shared = await ruleBasedForecaster.forecastByModels(range, [...models])
      const separate = await Promise.all(models.map((modelOverride) => ruleBasedForecaster.forecast({ ...range, modelOverride })))
      const pick = (list: Awaited<ReturnType<typeof ruleBasedForecaster.forecast>>) =>
        list.map((f) => ({ date: f.date.getTime(), rank: f.recommendedRank, occupancy: f.predictedOccupancy, adr: f.predictedAdr, model: f.rationale?.dayType?.model }))
      expect(shared.map(pick)).toEqual(separate.map(pick))
      // 単価優先は稼働優先より高いランクを狙う（重みが ADR に寄るため、少なくとも下回らない）
      const occupancyRanks = shared[1].map((f) => f.recommendedRank ?? 0)
      const adrRanks = shared[3].map((f) => f.recommendedRank ?? 0)
      expect(adrRanks.every((r, i) => r >= occupancyRanks[i])).toBe(true)
    })

    it('推奨行に新しいモデルバージョンが記録される', async () => {
      await setWeights(60, 20, 20)
      await recomputeAndReadRanks()
      const row = await prisma.aiPriceRecommendation.findFirstOrThrow({ where: { hotelId: HOTEL } })
      expect(row.modelVersion).toBe('rule-based-v6')
    })
  })

  describe('推奨ランクの調整とガードレール（#17）', () => {
    it('設定を保存すると監査ログに残り、GET で返る', async () => {
      await setWeights(0, 0, 100, { competitorOffsetPct: 10, minRank: 2, maxRank: 8, maxDailyRankChange: 2, hysteresisRanks: 1 })
      const res = await request(app)
        .get('/api/v1/pricing/strategy')
        .query({ hotelId: HOTEL })
        .set('Authorization', `Bearer ${token}`)
      expect(res.body.data).toMatchObject({ competitorOffsetPct: 10, minRank: 2, maxRank: 8, maxDailyRankChange: 2 })
      const log = await prisma.auditLog.findFirst({
        where: { tenantId: TENANT, entity: 'PricingStrategyConfig' },
        orderBy: { createdAt: 'desc' },
      })
      expect(log).not.toBeNull()
    })

    it('重みを送らずに調整だけを保存でき、重みは変わらない。重みを一部だけ送ると 400', async () => {
      await setWeights(20, 30, 50)
      const res = await request(app)
        .put('/api/v1/pricing/strategy')
        .set('Authorization', `Bearer ${token}`)
        .send({ hotelId: HOTEL, hysteresisRanks: 2 })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data).toMatchObject({ weightOccupancy: 20, weightAdr: 30, weightCompetitor: 50, hysteresisRanks: 2 })

      const partial = await request(app)
        .put('/api/v1/pricing/strategy')
        .set('Authorization', `Bearer ${token}`)
        .send({ hotelId: HOTEL, weightOccupancy: 100 })
      expect(partial.status).toBe(400)
    })

    it('下限が上限より大きければ 400', async () => {
      const res = await request(app)
        .put('/api/v1/pricing/strategy')
        .set('Authorization', `Bearer ${token}`)
        .send({ hotelId: HOTEL, weightOccupancy: 100, weightAdr: 0, weightCompetitor: 0, minRank: 9, maxRank: 3 })
      expect(res.status).toBe(400)
    })

    it('下限と上限の同時片方更新で逆転を残さない', async () => {
      await setWeights(100, 0, 0, { minRank: null, maxRank: null })
      const { updateStrategyService } = await import('../services/pricingService.js')
      const user = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })

      // 行ロックを先に取り、両方の更新が「下限も上限も未設定」の古い行を読んでから書き込みを待つ順序を作る
      let releaseLock!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
      const release = new Promise<void>((resolve) => { releaseLock = resolve })
      const lockTx = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "PricingStrategyConfig" SET "updatedAt" = "updatedAt" WHERE "hotelId" = ${HOTEL}`
        lockAcquired()
        await release
      })
      await acquired

      try {
        const lowerUpdate = updateStrategyService(HOTEL, { minRank: 8 }, user.id)
        await new Promise((resolve) => setTimeout(resolve, 50))
        const upperUpdate = updateStrategyService(HOTEL, { maxRank: 5 }, user.id)
        await new Promise((resolve) => setTimeout(resolve, 50))
        releaseLock()
        const results = await Promise.allSettled([lowerUpdate, upperUpdate])
        await lockTx

        expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)
        const after = await prisma.pricingStrategyConfig.findUniqueOrThrow({ where: { hotelId: HOTEL } })
        if (after.minRank != null && after.maxRank != null) expect(after.minRank).toBeLessThanOrEqual(after.maxRank)
      } finally {
        releaseLock()
        await setWeights(100, 0, 0, { minRank: null, maxRank: null })
      }
    })

    it('同時保存では監査ログに渡す更新前をロック取得後の値にする', async () => {
      await setWeights(100, 0, 0, { minRank: 1, maxRank: 10 })
      const { updateStrategyService } = await import('../services/pricingService.js')
      const user = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })

      // 行ロックを先に取り、2つの保存がどちらも初期値を読んでから書き込みを待つ順序を作る。
      // 直列化されていれば、後から入った保存の before は最初の保存後の値になる
      let releaseLock!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
      const release = new Promise<void>((resolve) => { releaseLock = resolve })
      const lockTx = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "PricingStrategyConfig" SET "updatedAt" = "updatedAt" WHERE "hotelId" = ${HOTEL}`
        lockAcquired()
        await release
      })
      await acquired

      try {
        const lowerUpdate = updateStrategyService(HOTEL, { minRank: 8 }, user.id)
        await new Promise((resolve) => setTimeout(resolve, 50))
        const upperUpdate = updateStrategyService(HOTEL, { maxRank: 9 }, user.id)
        await new Promise((resolve) => setTimeout(resolve, 50))
        releaseLock()
        const [lower, upper] = await Promise.all([lowerUpdate, upperUpdate])
        await lockTx

        const befores = [lower.before, upper.before]
        expect(befores.filter((before) => before?.minRank === 1 && before?.maxRank === 10)).toHaveLength(1)
        expect(befores.filter((before) => before?.minRank === 8 || before?.maxRank === 9)).toHaveLength(1)
      } finally {
        releaseLock()
        await setWeights(100, 0, 0, { minRank: null, maxRank: null })
      }
    })

    it('下限を設定すると、それより下のランクは推奨しない', async () => {
      // 競合観点だけならランク2。下限4で4に引き上げる
      await setWeights(0, 0, 100, { minRank: 4 })
      const ranks = await recomputeAndReadRanks()
      expect(ranks.every((r) => r === 4)).toBe(true)
    })

    it('相対ポジション +30% で、競合の中央値（10,000円）の1.3倍に近いランクを狙う', async () => {
      await setWeights(0, 0, 100, { competitorOffsetPct: 30 })
      const ranks = await recomputeAndReadRanks()
      // 13,000円に最も近いのは 15,000円のランク3（10,000円のランク2 より近い）
      expect(ranks.every((r) => r === 3)).toBe(true)
    })

    it('前回の推奨から動かせるのは1回あたり maxDailyRankChange まで', async () => {
      await setWeights(0, 0, 100) // 前回 = ランク2
      await recomputeAndReadRanks()
      await setWeights(0, 100, 0, { maxDailyRankChange: 3 }) // ADR観点ならランク9
      const ranks = await recomputeAndReadRanks()
      expect(ranks.every((r) => r === 5)).toBe(true)
    })

    it('取得から48時間を超えた競合価格は使わず、推奨理由に stale と残す', async () => {
      await prisma.competitorPriceData.updateMany({
        where: { tenantId: TENANT },
        data: { observedAt: addUtcDays(new Date(), -3) },
      })
      try {
        await setWeights(0, 50, 50)
        const ranks = await recomputeAndReadRanks()
        // 競合観点が外れて ADR 観点（ランク9）だけになる
        expect(ranks.every((r) => r === 9)).toBe(true)
        const row = await prisma.aiPriceRecommendation.findFirstOrThrow({ where: { hotelId: HOTEL } })
        const rationale = row.rationale as { version: number; excluded: Array<{ key: string; reason: string }> }
        expect(rationale.version).toBe(1)
        expect(rationale.excluded).toContainEqual({ key: 'competitor', reason: 'stale' })
      } finally {
        await prisma.competitorPriceData.updateMany({ where: { tenantId: TENANT }, data: { observedAt: null } })
      }
    })

    it('固定期間の日は再計算しても前回の推奨を残す。登録・削除は監査ログに残る', async () => {
      await setWeights(0, 0, 100)
      const before = await recomputeAndReadRanks() // すべてランク2

      const iso = (d: Date) => d.toISOString().slice(0, 10)
      const created = await request(app)
        .post('/api/v1/pricing/locks')
        .set('Authorization', `Bearer ${token}`)
        .send({ hotelId: HOTEL, startDate: iso(today), endDate: iso(addUtcDays(today, 1)), reason: '団体' })
      expect(created.status, JSON.stringify(created.body)).toBe(201)

      await setWeights(0, 100, 0)
      const after = await recomputeAndReadRanks()
      expect(after.slice(0, 2)).toEqual(before.slice(0, 2))
      expect(after.slice(2).every((r) => r === 9)).toBe(true)

      const list = await request(app).get('/api/v1/pricing/locks').query({ hotelId: HOTEL }).set('Authorization', `Bearer ${token}`)
      expect(list.body.data).toHaveLength(1)

      const removed = await request(app)
        .delete(`/api/v1/pricing/locks/${created.body.data.id}`)
        .query({ hotelId: HOTEL })
        .set('Authorization', `Bearer ${token}`)
      expect(removed.status).toBe(200)
      const actions = await prisma.auditLog.findMany({ where: { tenantId: TENANT, entity: 'PricingLockPeriod' } })
      expect(actions.map((a) => a.action).sort()).toEqual(['CREATE', 'DELETE'])
    })
  })

  describe('予測ADR（#77）', () => {
    it('再計算後も predictedAdr が入っている（実績ADRを推奨ランクへの価格変化率で補正）', async () => {
      await setWeights(0, 100, 0)
      await recomputeAndReadRanks()
      const rows = await prisma.aiPriceRecommendation.findMany({ where: { hotelId: HOTEL } })
      // 推奨ランク9 = 実績ADRに見合うランクなので、実績ADRがそのまま予測ADRになる
      expect(rows.every((r) => r.predictedAdr === 47_000)).toBe(true)

      await setWeights(0, 0, 100)
      await recomputeAndReadRanks()
      const lowered = await prisma.aiPriceRecommendation.findMany({ where: { hotelId: HOTEL } })
      // 推奨ランク2（10,000円）は基準ランク9（45,000円）の 2/9 倍
      expect(lowered.every((r) => r.predictedAdr === Math.round((47_000 * 10_000) / 45_000))).toBe(true)
    })

    it('着地シミュレーションは1名料金ではなく予測ADRで積み上がる', async () => {
      await setWeights(0, 100, 0)
      await recomputeAndReadRanks()

      const year = today.getUTCFullYear()
      const month = today.getUTCMonth() + 1
      const res = await request(app)
        .post('/api/v1/pricing/simulation/recompute')
        .set('Authorization', `Bearer ${token}`)
        .send({ hotelId: HOTEL, year, month })
      expect(res.status, JSON.stringify(res.body)).toBe(200)

      // 実績・予測ともに ADR は 47,000円なので着地ADRも 47,000円になる。
      // predictedAdr が無かった従来は予測日が1名料金（ランク9 = 45,000円）で積まれ、着地ADRが下がっていた
      expect(res.body.data.simulation.projectedAdr).toBe(47_000)
    })
  })

  describe('削除済み競合の除外（#90）', () => {
    it('論理削除した競合の価格は価格カレンダーの代表値に含まれない', async () => {
      await setWeights(100, 0, 0)
      await recomputeAndReadRanks()

      const deleted = await prisma.competitor.create({
        data: { tenantId: TENANT, hotelId: HOTEL, name: '削除済みの競合', isActive: false },
      })
      await prisma.competitorPriceData.create({
        data: {
          tenantId: TENANT,
          competitorId: deleted.id,
          date: today,
          price1P: 90_000,
          dataSource: 'manual',
        },
      })

      const res = await request(app)
        .get('/api/v1/pricing/calendar')
        .query({ hotelId: HOTEL, year: today.getUTCFullYear(), month: today.getUTCMonth() + 1 })
        .set('Authorization', `Bearer ${token}`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)

      const day = res.body.data.calendar.find(
        (d: { date: string }) => d.date === today.toISOString().slice(0, 10)
      )
      expect(day).toBeDefined()
      expect(day.competitorMaxPrice).toBe(10_000)
      expect(day.competitorMedianPrice).toBe(10_000)
    })
  })

  describe('IDeaS の運用を参考にした調整（D-11）', () => {
    const iso = (d: Date) => d.toISOString().slice(0, 10)
    const auth = () => ({ Authorization: `Bearer ${token}` })

    async function holdPriceBoundLock() {
      let releaseLock!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
      const release = new Promise<void>((resolve) => { releaseLock = resolve })
      const lockTx = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('price-bound-write'), hashtext(${HOTEL}))`
        lockAcquired()
        await release
      })
      await Promise.race([acquired, lockTx])
      return { lockTx, releaseLock }
    }

    async function waitForPriceBoundWaiter() {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
          SELECT granted
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND classid = hashtext('price-bound-write')
            AND objid = hashtext(${HOTEL})
            AND NOT granted
        `
        if (waiting.length > 0) return
        if (attempt === 99) throw new Error('価格の幅の登録がロック待ちになりませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }

    const readRationales = async () =>
      (
        await prisma.aiPriceRecommendation.findMany({ where: { hotelId: HOTEL, roomTypeId: null }, orderBy: { date: 'asc' } })
      ).map(
        (r) =>
          r.rationale as {
            guardrails: Array<{ key: string; from: number; to: number }>
            adjustments: Array<{ key: string; impact: number; input?: Record<string, unknown> }>
          }
      )

    it('期間・曜日ごとの価格の幅で推奨を止め、推奨理由に残る。登録・削除は監査ログに残る', async () => {
      await setWeights(0, 0, 100) // 競合観点だけならすべてランク2
      const everyDay = await request(app)
        .post('/api/v1/pricing/bounds')
        .set(auth())
        .send({ hotelId: HOTEL, startDate: iso(today), endDate: iso(endDate), minRank: 4, reason: '繁忙期の下限' })
      expect(everyDay.status, JSON.stringify(everyDay.body)).toBe(201)
      // 今日と同じ曜日だけ R6 に固定（後から登録したほうが優先）
      const oneWeekday = await request(app)
        .post('/api/v1/pricing/bounds')
        .set(auth())
        .send({ hotelId: HOTEL, startDate: iso(today), endDate: iso(endDate), weekdays: [today.getUTCDay()], minRank: 6, maxRank: 6 })
      expect(oneWeekday.status, JSON.stringify(oneWeekday.body)).toBe(201)

      const ranks = await recomputeAndReadRanks()
      expect(ranks[0]).toBe(6)
      expect(ranks.slice(1).every((r) => r === 4)).toBe(true)
      const rationales = await readRationales()
      expect(rationales[1].guardrails).toContainEqual({ key: 'periodMinRank', from: 2, to: 4 })

      const list = await request(app).get('/api/v1/pricing/bounds').query({ hotelId: HOTEL }).set(auth())
      expect(list.body.data).toHaveLength(2)

      for (const created of [everyDay, oneWeekday]) {
        const removed = await request(app)
          .delete(`/api/v1/pricing/bounds/${created.body.data.id}`)
          .query({ hotelId: HOTEL })
          .set(auth())
        expect(removed.status).toBe(200)
      }
      const actions = await prisma.auditLog.findMany({ where: { tenantId: TENANT, entity: 'PriceBoundPeriod' } })
      expect(actions.map((a) => a.action).sort()).toEqual(['CREATE', 'CREATE', 'DELETE', 'DELETE'])
      expect((await recomputeAndReadRanks()).every((r) => r === 2)).toBe(true)
    })

    it('下限も上限も無い・下限が上限より大きい価格の幅は 400', async () => {
      for (const body of [{}, { minRank: 8, maxRank: 3 }, { minRank: 2, weekdays: [1, 1] }]) {
        const res = await request(app)
          .post('/api/v1/pricing/bounds')
          .set(auth())
          .send({ hotelId: HOTEL, startDate: iso(today), endDate: iso(endDate), ...body })
        expect(res.status, JSON.stringify(body)).toBe(400)
      }
    })

    it('同時登録でも後から登録した価格の幅が優先される', async () => {
      const { lockTx, releaseLock } = await holdPriceBoundLock()
      try {
        const creating = request(app)
          .post('/api/v1/pricing/bounds')
          .set(auth())
          .send({ hotelId: HOTEL, startDate: iso(today), endDate: iso(endDate), minRank: 6 })
          .then((res) => res)
        await waitForPriceBoundWaiter()
        const existing = await prisma.priceBoundPeriod.create({
          data: { tenantId: TENANT, hotelId: HOTEL, startDate: today, endDate, weekdays: [], minRank: 4 },
        })
        releaseLock()

        const res = await creating
        await lockTx
        expect(res.status, JSON.stringify(res.body)).toBe(201)
        const saved = await prisma.priceBoundPeriod.findUniqueOrThrow({ where: { id: res.body.data.id } })
        expect(saved.createdAt.getTime()).toBeGreaterThan(existing.createdAt.getTime())

        const bounds = await prisma.priceBoundPeriod.findMany({ where: { hotelId: HOTEL } })
        expect(resolvePriceBounds(bounds, today, { minRank: null, maxRank: null }).minRank).toBe(6)
      } finally {
        releaseLock()
        await prisma.priceBoundPeriod.deleteMany({ where: { hotelId: HOTEL } })
      }
    })

    it('市場の動き（エージェントが集めたもの）を予測稼働率に足し、推奨理由に残す（D-13）', async () => {
      await setWeights(100, 0, 0)
      await recomputeAndReadRanks()
      const before = await readPredictedOccupancy()
      await prisma.marketSignal.create({
        data: {
          tenantId: TENANT,
          hotelId: HOTEL,
          kind: 'access',
          title: '新しい直行便',
          summary: '冬ダイヤで増便',
          periodStart: today,
          periodEnd: endDate,
          direction: 'up',
          magnitude: 'medium',
        },
      })
      try {
        await recomputeAndReadRanks()
        const after = await readPredictedOccupancy()
        after.forEach((occ, i) => expect(occ).toBeGreaterThan(before[i]))
        const row = await prisma.aiPriceRecommendation.findFirstOrThrow({ where: { hotelId: HOTEL, roomTypeId: null, date: today } })
        const market = (row.rationale as { adjustments: Array<{ key: string; impact: number }> }).adjustments.find((a) => a.key === 'market')
        expect(market?.impact).toBe(0.03)
      } finally {
        await prisma.marketSignal.deleteMany({ where: { hotelId: HOTEL } })
      }
    })

    it('販売停止で縮んだ実績は、販売可能室数ベースの稼働率を予測に使わない', async () => {
      await setWeights(100, 0, 0)
      const dates = [7, 14, 21, 28].map((days) => addUtcDays(today, -days))
      const range = { hotelId: HOTEL, startDate: today, endDate: today }
      const before = (await ruleBasedForecaster.forecast(range))[0].predictedOccupancy
      // 100室中50室だけ売れた実績。販売可能室数は50室なので表示上の稼働率は100%だが、
      // 客室数を分母にするAI予測へ入れる実績は50%のまま変わらない
      await prisma.dailyData.updateMany({
        where: { hotelId: HOTEL, date: { in: dates } },
        data: { occupancy: 1, availableRooms: 50, soldRooms: 50 },
      })
      try {
        const after = (await ruleBasedForecaster.forecast(range))[0].predictedOccupancy
        expect(after).toBe(before)
      } finally {
        await prisma.dailyData.updateMany({
          where: { hotelId: HOTEL, date: { in: dates } },
          data: { occupancy: 0.5, availableRooms: null, soldRooms: 50 },
        })
      }
    })

    it('特殊日に登録した期間の実績は、同曜日平均の基準に使わない', async () => {
      await setWeights(100, 0, 0)
      const lastWeek = { gte: addUtcDays(today, -14), lte: addUtcDays(today, -1) }
      // 直近2週間だけ満室（台風明けの特需などを想定）。同曜日は中央値なので、1週だけの外れ値では動かない
      await prisma.dailyData.updateMany({ where: { hotelId: HOTEL, date: lastWeek }, data: { occupancy: 1, soldRooms: 100 } })
      try {
        await recomputeAndReadRanks()
        const withSpike = await readPredictedOccupancy()
        const created = await request(app)
          .post('/api/v1/events')
          .set(auth())
          .send({
            hotelId: HOTEL,
            name: '台風の影響',
            type: 'weather',
            startDate: iso(addUtcDays(today, -14)),
            endDate: iso(addUtcDays(today, -1)),
            excludeFromHistory: true,
          })
        expect(created.status, JSON.stringify(created.body)).toBe(201)
        await recomputeAndReadRanks()
        const excluded = await readPredictedOccupancy()
        // 満室の2週を外すと同曜日の中央値（0.75 → 0.5）と近傍（満室の日が近傍から消える）が戻り、予測稼働率が下がる。
        // v6 は近傍の着地を強く混ぜるので、ランクの丸めでは差が消える日があるため予測稼働率で比べる
        excluded.forEach((occ, i) => expect(occ).toBeLessThan(withSpike[i]))
      } finally {
        await prisma.dailyData.updateMany({ where: { hotelId: HOTEL, date: lastWeek }, data: { occupancy: 0.5, soldRooms: 50 } })
        await prisma.event.deleteMany({ where: { hotelId: HOTEL } })
      }
    })

    it('前年同曜日より予約が速い日は予測を引き上げ、予約済みの室数を下限にする', async () => {
      await setWeights(100, 0, 0)
      const baseline = await recomputeAndReadRanks()
      const target = addUtcDays(today, 3)
      const lastYear = addUtcDays(target, -364)
      const floorTarget = addUtcDays(today, 5)
      await prisma.bookingCurveData.createMany({
        data: [
          // 今年: 残3日で30室。前年同曜日: 残3日で20室、最終90室 → ペース比1.5
          { tenantId: TENANT, hotelId: HOTEL, stayDate: target, daysBefore: 3, roomsBooked: 30 },
          { tenantId: TENANT, hotelId: HOTEL, stayDate: lastYear, daysBefore: 3, roomsBooked: 20 },
          // 前年と比べられなくても、残5日で96室入っていればそれが下限
          { tenantId: TENANT, hotelId: HOTEL, stayDate: floorTarget, daysBefore: 5, roomsBooked: 96 },
        ],
      })
      // 前年の最終販売室数（稼働率は入れない＝前年比較の稼働率には使わせない）
      await prisma.dailyData.create({ data: { tenantId: TENANT, hotelId: HOTEL, date: lastYear, soldRooms: 90 } })
      try {
        const ranks = await recomputeAndReadRanks()
        expect(ranks[3]).toBeGreaterThan(baseline[3])
        expect(ranks[5]).toBe(10)
        const rationales = await readRationales()
        expect(rationales[3].adjustments.find((a) => a.key === 'pace')?.input).toMatchObject({ ratio: 1.5, leadDays: 3 })
        expect(rationales[5].adjustments.map((a) => a.key)).toContain('otbFloor')
      } finally {
        await prisma.bookingCurveData.deleteMany({ where: { hotelId: HOTEL } })
        await prisma.dailyData.deleteMany({ where: { hotelId: HOTEL, date: lastYear } })
      }
    })
  })
})
