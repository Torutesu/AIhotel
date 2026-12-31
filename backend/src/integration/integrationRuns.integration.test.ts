import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { addUtcDays, todayJst } from '../lib/date.js'

// 受信の記録と通知（#141・#144 — P0-2）の統合テスト。
// - 受け口の取り込みは、成功・失敗とも1回ずつ記録される（本文の値は残さない）
// - 失敗・中断は種類ごとにその日の最初の1回だけアラート。同じ種類が成功すると解決する（「届いていない」アラートも）
// - 一定時間届かなければ、監視がアラートを立てて通知する。止まっている間は最初の1回だけ
//
// DATABASE_URL が無ければスキップする。データはプレフィクス irtest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'irtest'
const PASSWORD = 'Test123456'
const TENANT = `${PREFIX}-tenant`
const HOTEL_INGEST = `${PREFIX}-hotel-ingest`
const HOTEL_REPORT = `${PREFIX}-hotel-report`
const HOTEL_SNAPSHOT = `${PREFIX}-hotel-snapshot`
const HOTEL_STALE = `${PREFIX}-hotel-stale`
const HOTEL_REVOKED = `${PREFIX}-hotel-revoked`
const ADMIN = `${PREFIX}-admin@example.com`
const MANAGER = `${PREFIX}-manager@example.com`
const OPERATOR = `${PREFIX}-operator@example.com`

describeIntegration('受信の記録と通知（#141・#144）', () => {
  let app: Express
  let prisma: PrismaClient
  const tokens: Record<string, string> = {}
  const keys: Record<string, { key: string; id: string }> = {}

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

  async function issueKey(hotelId: string) {
    const res = await request(app)
      .post('/api/v1/settings/integration-keys')
      .set('Authorization', `Bearer ${tokens.admin}`)
      .send({ hotelId, name: '取得PC' })
    expect(res.status, JSON.stringify(res.body)).toBe(201)
    return { key: res.body.data.key as string, id: res.body.data.id as string }
  }

  const openAlerts = (hotelId: string, ruleKeyPrefix: string) =>
    prisma.alert.findMany({
      where: { hotelId, ruleKey: { startsWith: ruleKeyPrefix }, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
    })

  async function expectWaitsForIntegrationAlertLock<T>(hotelId: string, start: () => Promise<T>): Promise<T> {
    let releaseLock!: () => void
    const release = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    let signalLocked!: () => void
    const locked = new Promise<void>((resolve) => {
      signalLocked = resolve
    })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('integration-alert-write'), hashtext(${hotelId}))`
      signalLocked()
      await release
    })
    await locked

    let completed = false
    const running = start().then((result) => {
      completed = true
      return result
    })
    try {
      // 時間だけで判断すると、遅いだけの処理をロック待ちと誤認する。
      // 同じ advisory lock を granted=false で待っている行が出ることを確かめる
      const deadline = Date.now() + 2000
      let waiting = false
      while (!waiting && Date.now() < deadline) {
        const rows = await prisma.$queryRaw<{ waiting: number }[]>`
          SELECT 1 AS waiting FROM pg_locks
          WHERE locktype = 'advisory' AND objsubid = 2 AND NOT granted
            AND classid = hashtext('integration-alert-write')::oid
            AND objid = hashtext(${hotelId})::oid
          LIMIT 1
        `
        waiting = rows.length > 0
        if (completed) break
        if (!waiting) await new Promise((resolve) => setTimeout(resolve, 25))
      }
      expect(waiting).toBe(true)
    } finally {
      releaseLock()
      await lockTx
    }
    const result = await running
    expect(completed).toBe(true)
    return result
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()

    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: 'テナント' } })
    await prisma.hotel.createMany({
      data: [HOTEL_INGEST, HOTEL_REPORT, HOTEL_SNAPSHOT, HOTEL_STALE, HOTEL_REVOKED].map((id) => ({ id, tenantId: TENANT, name: id, totalRooms: 50 })),
    })
    const password = await bcrypt.hash(PASSWORD, 10)
    await prisma.user.createMany({
      data: [
        { email: ADMIN, password, name: '管理者', role: 'ADMIN', tenantId: TENANT },
        { email: MANAGER, password, name: 'マネージャー', role: 'MANAGER', tenantId: TENANT },
        { email: OPERATOR, password, name: 'オペレーター', role: 'OPERATOR', tenantId: TENANT },
      ],
    })
    tokens.admin = await login(ADMIN)
    tokens.manager = await login(MANAGER)
    tokens.operator = await login(OPERATOR)
    for (const hotelId of [HOTEL_INGEST, HOTEL_REPORT, HOTEL_SNAPSHOT, HOTEL_STALE, HOTEL_REVOKED]) keys[hotelId] = await issueKey(hotelId)
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  describe('取り込みの記録', () => {
    it('成功は件数・鍵と一緒に残り、試行は試行として残る', async () => {
      const { key, id } = keys[HOTEL_INGEST]
      const rows = [
        { date: '2026-11-01', soldRooms: 30, totalRevenue: 600000 },
        { date: '2026-11-02', soldRooms: 31, totalRevenue: 610000 },
      ]
      const dry = await request(app)
        .post('/api/v1/integrations/imports/daily-data')
        .set('Authorization', `Bearer ${key}`)
        .send({ rows, dryRun: true })
      expect(dry.status).toBe(200)
      const ok = await request(app).post('/api/v1/integrations/imports/daily-data').set('Authorization', `Bearer ${key}`).send({ rows })
      expect(ok.status).toBe(200)

      const runs = await prisma.integrationRun.findMany({ where: { hotelId: HOTEL_INGEST }, orderBy: { createdAt: 'asc' } })
      expect(runs).toHaveLength(2)
      expect(runs[0]).toMatchObject({ kind: 'daily-data', status: 'SUCCEEDED', dryRun: true, rowCount: 2, httpStatus: 200 })
      expect(runs[1]).toMatchObject({ kind: 'daily-data', status: 'SUCCEEDED', dryRun: false, rowCount: 2, integrationKeyId: id })
      // 本文の値（売上）は残らない
      expect(JSON.stringify(runs)).not.toContain('600000')
    })

    it('失敗も残り、その日の最初の1回だけアラートになる', async () => {
      const { key } = keys[HOTEL_INGEST]
      for (let i = 0; i < 2; i++) {
        const res = await request(app)
          .post('/api/v1/integrations/imports/otb')
          .set('Authorization', `Bearer ${key}`)
          .send({ rows: [{ stayDate: 'not-a-date', roomsBooked: 1 }] })
        expect(res.status).toBe(400)
      }
      const failed = await prisma.integrationRun.findMany({ where: { hotelId: HOTEL_INGEST, status: 'FAILED' } })
      expect(failed).toHaveLength(2)
      expect(failed[0]).toMatchObject({ kind: 'otb', httpStatus: 400, rowCount: 1 })
      expect(failed[0].message).toContain('バリデーションエラー')
      expect(failed[0].message).not.toContain('not-a-date')

      const alerts = await openAlerts(HOTEL_INGEST, 'INTEGRATION_FAILED:')
      expect(alerts).toHaveLength(1)
      expect(alerts[0]).toMatchObject({ severity: 'YELLOW', level: 5, linkTab: 'settings' })
    })

    it('JSON が壊れた本文も、失敗として記録に残る（本文を読む前に落ちる失敗）', async () => {
      const { key } = keys[HOTEL_REPORT]
      const res = await request(app)
        .post('/api/v1/integrations/imports/reservations')
        .set('Authorization', `Bearer ${key}`)
        .set('Content-Type', 'application/json')
        .send('{"rows": [')
      expect(res.status).toBe(400)
      const runs = await prisma.integrationRun.findMany({ where: { hotelId: HOTEL_REPORT, kind: 'reservations' } })
      expect(runs).toHaveLength(1)
      expect(runs[0]).toMatchObject({ status: 'FAILED', httpStatus: 400, rowCount: null })
      // ほかのテストの件数に響かないよう片付ける
      await prisma.integrationRun.deleteMany({ where: { id: runs[0].id } })
      await prisma.alert.deleteMany({ where: { hotelId: HOTEL_REPORT, ruleKey: { startsWith: 'INTEGRATION_FAILED:reservations' } } })
    })

    it('同じ ruleKey のアラートを同時に開いても1件だけになる', async () => {
      const { openIntegrationAlert } = await import('../services/integrationRunService.js')
      const ruleKey = `INTEGRATION_RACE_TEST:${Date.now()}`
      const results = await Promise.all(
        Array.from({ length: 12 }, () =>
          openIntegrationAlert({ id: HOTEL_REPORT, tenantId: TENANT }, ruleKey, 'YELLOW', '同時の失敗', '同時に届いた失敗')
        )
      )
      expect(results.filter(Boolean)).toHaveLength(1)
      expect(
        await prisma.alert.count({
          where: { hotelId: HOTEL_REPORT, ruleKey, status: { in: ['OPEN', 'ACKNOWLEDGED'] } },
        })
      ).toBe(1)
    })

    it('受信の記録はアラート開閉と同じ鍵で直列化される', async () => {
      const { recordIntegrationRunService } = await import('../services/integrationRunService.js')
      const result = await expectWaitsForIntegrationAlertLock(HOTEL_REPORT, () =>
        recordIntegrationRunService({
          tenantId: TENANT,
          hotelId: HOTEL_REPORT,
          integrationKeyId: keys[HOTEL_REPORT].id,
          kind: 'competitor-prices',
          status: 'SUCCEEDED',
        })
      )
      expect(result.failedResolved).toBe(0)
      await prisma.integrationRun.deleteMany({ where: { id: result.id } })
    })

    it('届いていないかの監視は受信の記録と同じ鍵で直列化される', async () => {
      const { checkStaleIntegrationsService } = await import('../services/integrationRunService.js')
      await expectWaitsForIntegrationAlertLock(HOTEL_STALE, () => checkStaleIntegrationsService())
    })

    it('TLの受信監視と料金ランク確定はアラート開閉と同じ鍵で直列化される', async () => {
      const { checkSiteControllerWatchService } = await import('../services/siteControllerWatchService.js')
      await prisma.hotel.update({ where: { id: HOTEL_REPORT }, data: { scRateGroupCode: 'BASE' } })
      await prisma.hotelIntegration.upsert({
        where: { hotelId_kind: { hotelId: HOTEL_REPORT, kind: 'SITE_CONTROLLER' } },
        update: { product: 'TLリンカーン', status: 'ACTIVE' },
        create: { tenantId: TENANT, hotelId: HOTEL_REPORT, kind: 'SITE_CONTROLLER', product: 'TLリンカーン', status: 'ACTIVE' },
      })
      const servicePrisma = (await import('../lib/prisma.js')).prisma
      const mutableCapture = servicePrisma.siteControllerCapture as unknown as { findFirst: unknown }
      const originalFindFirst = mutableCapture.findFirst as (args?: unknown) => Promise<unknown>
      let readBeforeLock = false
      mutableCapture.findFirst = (args?: unknown) => {
        readBeforeLock = true
        return originalFindFirst.call(servicePrisma.siteControllerCapture, args)
      }
      try {
        await expectWaitsForIntegrationAlertLock(HOTEL_REPORT, () => checkSiteControllerWatchService())
      } finally {
        mutableCapture.findFirst = originalFindFirst
      }
      expect(readBeforeLock).toBe(false)

      const stayDate = '2026-12-20'
      const capture = {
        hotelId: HOTEL_REPORT,
        runId: `tl-lock-${Date.now()}`, source: 'TL_LINCOLN' as const, capturedAt: new Date().toISOString(),
        rateGroupCode: 'BASE', roomTypeCode: '', stayFrom: stayDate, stayTo: stayDate, complete: true,
        rows: [{ date: stayDate, rankCode: 'A' }],
      }
      const { importSiteControllerCapture } = await import('../services/siteControllerCaptureService.js')
      const result = await expectWaitsForIntegrationAlertLock(HOTEL_REPORT, () => importSiteControllerCapture(capture))
      expect(result).toMatchObject({ runId: capture.runId, rows: 1 })
      await prisma.siteControllerCapture.deleteMany({ where: { hotelId: HOTEL_REPORT, runId: capture.runId } })
      await prisma.hotelIntegration.deleteMany({ where: { hotelId: HOTEL_REPORT, kind: 'SITE_CONTROLLER' } })
    })

    it('失敗のアラートは同じ種類が成功したら解決し、そのあとの失敗はまたアラートになる', async () => {
      const { key } = keys[HOTEL_INGEST]
      // 別の種類（PC の報告）の成功では解決しない
      const report = await request(app).post('/api/v1/integrations/runs').set('Authorization', `Bearer ${key}`).send({ status: 'SUCCEEDED' })
      expect(report.status, JSON.stringify(report.body)).toBe(201)
      expect(report.body.data.alertsResolved).toBe(0)
      expect(await openAlerts(HOTEL_INGEST, 'INTEGRATION_FAILED:')).toHaveLength(1)

      // 試行（dryRun）の成功でも解決しない
      // OTB は取込日より前の宿泊日を受け付けないので、今日（日本時間）を基準にする
      const valid = { rows: [{ stayDate: addUtcDays(todayJst(), 30).toISOString().slice(0, 10), roomsBooked: 3 }] }
      const dry = await request(app).post('/api/v1/integrations/imports/otb').set('Authorization', `Bearer ${key}`).send({ ...valid, dryRun: true })
      expect(dry.status, JSON.stringify(dry.body)).toBe(200)
      expect(await openAlerts(HOTEL_INGEST, 'INTEGRATION_FAILED:')).toHaveLength(1)

      const ok = await request(app).post('/api/v1/integrations/imports/otb').set('Authorization', `Bearer ${key}`).send(valid)
      expect(ok.status, JSON.stringify(ok.body)).toBe(200)
      expect(await openAlerts(HOTEL_INGEST, 'INTEGRATION_FAILED:')).toHaveLength(0)
      const resolved = await prisma.alert.findMany({ where: { hotelId: HOTEL_INGEST, ruleKey: { startsWith: 'INTEGRATION_FAILED:' } } })
      expect(resolved).toHaveLength(1)
      expect(resolved[0].status).toBe('RESOLVED')
      expect(resolved[0].resolvedAt).not.toBeNull()

      const again = await request(app)
        .post('/api/v1/integrations/imports/otb')
        .set('Authorization', `Bearer ${key}`)
        .send({ rows: [{ stayDate: 'not-a-date', roomsBooked: 1 }] })
      expect(again.status).toBe(400)
      expect(await openAlerts(HOTEL_INGEST, 'INTEGRATION_FAILED:otb:')).toHaveLength(1)
    })

    it('分割取り込みの途中（202）は「届いた」に数えず、アラートを解決しない', async () => {
      const { openIntegrationAlert, RULE_INTEGRATION_STALE } = await import('../services/integrationRunService.js')
      await openIntegrationAlert({ id: HOTEL_INGEST, tenantId: TENANT }, RULE_INTEGRATION_STALE, 'RED', '届いていない', 'テスト')
      const { key } = keys[HOTEL_INGEST]
      const res = await request(app)
        .post('/api/v1/integrations/imports/reservations')
        .set('Authorization', `Bearer ${key}`)
        .send({
          mode: 'upsert',
          stayFrom: '2026-12-01',
          stayTo: '2026-12-31',
          rows: [{ reservationCode: 'PENDING-1', bookedDate: '2026-11-01', checkInDate: '2026-12-10', nights: 1, rooms: 1 }],
          batch: { id: 'pending-count-1', chunkIndex: 0, chunkCount: 2, stayFrom: '2026-12-01', stayTo: '2026-12-31' },
        })
      expect(res.status, JSON.stringify(res.body)).toBe(202)
      expect(await openAlerts(HOTEL_INGEST, RULE_INTEGRATION_STALE)).toHaveLength(1)

      const view = await request(app)
        .get('/api/v1/settings/integration-runs')
        .query({ hotelId: HOTEL_INGEST })
        .set('Authorization', `Bearer ${tokens.manager}`)
      expect(view.body.data.lastReceivedByKind.reservations).toBeNull()
      await prisma.alert.deleteMany({ where: { hotelId: HOTEL_INGEST, ruleKey: RULE_INTEGRATION_STALE } })
    })

    it('予約スナップショットは確定だけを「届いた」に数える', async () => {
      const { openIntegrationAlert, RULE_INTEGRATION_STALE } = await import('../services/integrationRunService.js')
      await openIntegrationAlert({ id: HOTEL_SNAPSHOT, tenantId: TENANT }, RULE_INTEGRATION_STALE, 'RED', '届いていない', 'テスト')
      const { key } = keys[HOTEL_SNAPSHOT]
      const runId = 'snapshot-ingest-count'
      const body = {
        runId,
        capturedAt: new Date().toISOString(),
        stayFrom: '2027-01-01',
        stayTo: '2027-01-31',
        expectedChunks: 1,
        chunkIndex: 0,
        rows: [{ reservationCode: 'SNAPSHOT-COUNT-1', bookedDate: '2026-12-01', checkInDate: '2027-01-10', nights: 1, rooms: 1 }],
      }
      const stage = await request(app)
        .post('/api/v1/integrations/imports/reservation-snapshots')
        .set('Authorization', `Bearer ${key}`)
        .send(body)
      expect(stage.status, JSON.stringify(stage.body)).toBe(200)
      expect(await openAlerts(HOTEL_SNAPSHOT, RULE_INTEGRATION_STALE)).toHaveLength(1)

      const before = await request(app)
        .get('/api/v1/settings/integration-runs')
        .query({ hotelId: HOTEL_SNAPSHOT })
        .set('Authorization', `Bearer ${tokens.manager}`)
      expect(before.body.data.lastReceivedAt).toBeNull()

      const commit = await request(app)
        .post('/api/v1/integrations/imports/reservation-snapshots/commit')
        .set('Authorization', `Bearer ${key}`)
        .send({ runId, expectedRows: 1, complete: true })
      expect(commit.status, JSON.stringify(commit.body)).toBe(200)
      expect(await openAlerts(HOTEL_SNAPSHOT, RULE_INTEGRATION_STALE)).toHaveLength(0)

      const after = await request(app)
        .get('/api/v1/settings/integration-runs')
        .query({ hotelId: HOTEL_SNAPSHOT })
        .set('Authorization', `Bearer ${tokens.manager}`)
      expect(after.body.data.lastReceivedAt).not.toBeNull()
      expect(after.body.data.lastReceivedByKind.reservations).not.toBeNull()
      await prisma.alert.deleteMany({ where: { hotelId: HOTEL_SNAPSHOT, ruleKey: RULE_INTEGRATION_STALE } })
    })

    it('一覧は MANAGER まで見られて、OPERATOR は見られない', async () => {
      const res = await request(app)
        .get('/api/v1/settings/integration-runs')
        .query({ hotelId: HOTEL_INGEST })
        .set('Authorization', `Bearer ${tokens.manager}`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data.hasActiveKey).toBe(true)
      expect(res.body.data.stale).toBe(false)
      expect(res.body.data.lastReceivedAt).not.toBeNull()
      expect(res.body.data.lastReceivedByKind['daily-data']).not.toBeNull()
      expect(res.body.data.lastReceivedByKind.otb).not.toBeNull()
      expect(res.body.data.lastReceivedByKind.reservations).toBeNull()
      expect(res.body.data.runs[0].integrationKeyName).toBe('取得PC')

      const forbidden = await request(app)
        .get('/api/v1/settings/integration-runs')
        .query({ hotelId: HOTEL_INGEST })
        .set('Authorization', `Bearer ${tokens.operator}`)
      expect(forbidden.status).toBe(403)
    })
  })

  describe('取得 PC からの報告', () => {
    it('中断（PMS の夜間バッチ未完了）はアラートになり、一覧の最後の報告に出る', async () => {
      const { key } = keys[HOTEL_REPORT]
      const res = await request(app)
        .post('/api/v1/integrations/runs')
        .set('Authorization', `Bearer ${key}`)
        .send({
          status: 'ABORTED',
          startedAt: '2026-12-08T03:00:00+09:00',
          finishedAt: '2026-12-08T03:00:05+09:00',
          message: 'PMS の業務日付が前日のまま（夜間バッチ未完了）',
        })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(res.body.data.alertCreated).toBe(true)

      const alerts = await openAlerts(HOTEL_REPORT, 'INTEGRATION_FAILED:')
      expect(alerts).toHaveLength(1)
      expect(alerts[0].title).toBe('取得 PC が取得を中止しました')
      expect(alerts[0].message).toContain('夜間バッチ未完了')

      const view = await request(app)
        .get('/api/v1/settings/integration-runs')
        .query({ hotelId: HOTEL_REPORT })
        .set('Authorization', `Bearer ${tokens.admin}`)
      expect(view.body.data.lastReport).toMatchObject({ status: 'ABORTED' })
      // 報告は「データが届いた」には数えない
      expect(view.body.data.lastReceivedAt).toBeNull()
    })

    it('不正な報告は 400', async () => {
      const { key } = keys[HOTEL_REPORT]
      const res = await request(app)
        .post('/api/v1/integrations/runs')
        .set('Authorization', `Bearer ${key}`)
        .send({ status: 'DONE' })
      expect(res.status).toBe(400)
    })

    it('中断のアラートは、次に成功を報告したら解決する', async () => {
      const { key } = keys[HOTEL_REPORT]
      expect(await openAlerts(HOTEL_REPORT, 'INTEGRATION_FAILED:agent-report:')).toHaveLength(1)
      const res = await request(app)
        .post('/api/v1/integrations/runs')
        .set('Authorization', `Bearer ${key}`)
        .send({ status: 'SUCCEEDED', message: '再実行で取得できた' })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(res.body.data.alertsResolved).toBe(1)
      expect(await openAlerts(HOTEL_REPORT, 'INTEGRATION_FAILED:')).toHaveLength(0)
    })
  })

  describe('届いていないときの監視', () => {
    it.each(['DGAP_V12','FULL'] as const)('%s 開始前は待機し、鍵なしでも初回未着を検出し、指定形式の確定後にのみ解消する', async (format) => {
      const { checkStaleIntegrationsService, getIntegrationRunsService } = await import('../services/integrationRunService.js')
      const { config } = await import('../lib/config.js')
      const { loadRecommendationHold } = await import('../services/recommendationHold.js')
      const hotelId = PREFIX + '-watch'
      const scope = { hotelId, tenantId: TENANT }
      await prisma.hotel.create({ data: { id: hotelId, tenantId: TENANT, name: hotelId, totalRooms: 30 } })
      const now = new Date()
      const start = new Date(+now - (config.INTEGRATION_STALE_HOURS + 1) * 3600000)
      const monitor = (time = now) => checkStaleIntegrationsService({now: time, notifier: {emails: [], webhookUrl: ''}})
      config.DGAP_SETTINGS.push({ ...scope, emails: ['test@example.test'], reservationFormat: format, individualPricing: true, reservationWatchFrom: start.toISOString() })
      try {
        await monitor(new Date(+start - 1))
        expect(await openAlerts(hotelId, 'INTEGRATION_STALE')).toHaveLength(0)
        const day = new Date(now.toISOString().slice(0, 10))
        const reason = async () => (await loadRecommendationHold(hotelId, day, day, day))(day, now)
        expect(await reason()).toBe('対象日のDGAP予約未着')
        const row = await prisma.reservationCapture.create({data: { ...scope, format: format === 'FULL' ? 'DGAP_V12' : 'FULL', runId: 'fixture',
          capturedAt: now, stayFrom: now, stayTo: now, expectedChunks: 1 }})
        await monitor()
        await monitor()
        expect(await openAlerts(hotelId, 'INTEGRATION_STALE')).toHaveLength(1)
        expect((await getIntegrationRunsService(hotelId, 10, now)).stale).toBe(true)
        await prisma.reservationCapture.update({where: {id: row.id}, data: {status: 'APPLIED', committedAt: now}})
        await monitor()
        expect((await getIntegrationRunsService(hotelId, 10, now)).stale).toBe(true)
        expect(await reason()).toBe('対象日のDGAP予約未着')
        await prisma.reservationCapture.update({where: {id: row.id}, data: {format}})
        await monitor()
        expect(await openAlerts(hotelId, 'INTEGRATION_STALE')).toHaveLength(0)
        expect((await getIntegrationRunsService(hotelId, 10, now)).stale).toBe(false)
        expect(await reason()).toBe('再計算中')
        await prisma.reservationCapture.update({where: {id: row.id}, data: {recomputeStatus: 'SUCCEEDED'}})
        expect(await reason()).toBeNull()
      } finally {
        config.DGAP_SETTINGS.pop()
        await prisma.hotel.delete({where: {id: hotelId}})
      }
    })

    it('しきい値を超えたら1回だけ通知し、届いたら解決する。失効した鍵のホテルは見ない', async () => {
      const { checkStaleIntegrationsService } = await import('../services/integrationRunService.js')
      const { MemoryMailer } = await import('../lib/mailer.js')
      const mailer = new MemoryMailer()
      const webhookCalls: string[] = []
      const fetchImpl = (async (_url: string, init?: RequestInit) => {
        webhookCalls.push(String(init?.body))
        return new Response('ok', { status: 200 })
      }) as typeof fetch
      const deps = { notifier: { mailer, emails: ['support@example.com'], webhookUrl: 'https://hooks.example.com/x', fetchImpl } }

      // 鍵を発行してから31時間、一度も届いていない
      const longAgo = new Date(Date.now() - 31 * 3_600_000)
      await prisma.integrationKey.update({ where: { id: keys[HOTEL_STALE].id }, data: { createdAt: longAgo } })
      // 失効した鍵のホテルは、届いていなくても対象外
      await prisma.integrationKey.update({
        where: { id: keys[HOTEL_REVOKED].id },
        data: { createdAt: longAgo, revokedAt: new Date() },
      })

      await checkStaleIntegrationsService(deps)
      const alerts = await openAlerts(HOTEL_STALE, 'INTEGRATION_STALE')
      expect(alerts).toHaveLength(1)
      expect(alerts[0]).toMatchObject({ severity: 'RED', level: 5, title: 'PMS のデータが届いていません' })
      expect(alerts[0].message).toContain('一度も届いていません')
      const staleMails = mailer.sent.filter((m) => m.subject.includes(HOTEL_STALE))
      expect(staleMails).toHaveLength(1)
      expect(staleMails[0].to).toBe('support@example.com')
      expect(webhookCalls.filter((b) => b.includes(HOTEL_STALE))).toHaveLength(1)
      expect(await openAlerts(HOTEL_REVOKED, 'INTEGRATION_STALE')).toHaveLength(0)

      // 止まっている間にもう一度動いても、通知は増えない
      await checkStaleIntegrationsService(deps)
      expect(mailer.sent.filter((m) => m.subject.includes(HOTEL_STALE))).toHaveLength(1)
      expect(await openAlerts(HOTEL_STALE, 'INTEGRATION_STALE')).toHaveLength(1)

      const view = await request(app)
        .get('/api/v1/settings/integration-runs')
        .query({ hotelId: HOTEL_STALE })
        .set('Authorization', `Bearer ${tokens.admin}`)
      expect(view.body.data.stale).toBe(true)

      // 届いたら、その場で解決する
      const ok = await request(app)
        .post('/api/v1/integrations/imports/otb')
        .set('Authorization', `Bearer ${keys[HOTEL_STALE].key}`)
        .send({ capturedDate: '2026-11-01', rows: [{ stayDate: '2026-12-20', roomsBooked: 3 }] })
      expect(ok.status, JSON.stringify(ok.body)).toBe(200)
      expect(await openAlerts(HOTEL_STALE, 'INTEGRATION_STALE')).toHaveLength(0)

      // 監視をもう一度動かしても、開き直さない
      await checkStaleIntegrationsService(deps)
      expect(await openAlerts(HOTEL_STALE, 'INTEGRATION_STALE')).toHaveLength(0)
    })

    it('メールの送信に失敗した通知は、次の監視で1回だけ送り直す', async () => {
      const { recordIntegrationRunService, checkStaleIntegrationsService } = await import('../services/integrationRunService.js')
      const { MemoryMailer } = await import('../lib/mailer.js')
      const broken = { enabled: true, send: async () => { throw new Error('smtp down') } }
      const failed = { tenantId: TENANT, hotelId: HOTEL_REVOKED, integrationKeyId: null, kind: 'groups' as const, status: 'FAILED' as const, message: '取り込めませんでした' }
      await recordIntegrationRunService(failed, { awaitNotify: true, notifier: { mailer: broken, emails: ['support@example.com'], webhookUrl: '' } })
      const mailer = new MemoryMailer()
      const deps = { notifier: { mailer, emails: ['support@example.com'], webhookUrl: '' } }
      const mails = () => mailer.sent.filter((m) => m.subject.includes(HOTEL_REVOKED) && m.text.includes('取り込めませんでした'))
      await checkStaleIntegrationsService(deps)
      expect(mails()).toHaveLength(1)
      await checkStaleIntegrationsService(deps)
      expect(mails()).toHaveLength(1)
    })

    it('確定済みの送り直しでは、失敗した取込のアラートを解決しない', async () => {
      const { recordIntegrationRunService } = await import('../services/integrationRunService.js')
      const run = { tenantId: TENANT, hotelId: HOTEL_REVOKED, integrationKeyId: null, kind: 'reservations' as const }
      await recordIntegrationRunService({ ...run, status: 'FAILED', message: '経路が未登録です' })
      await recordIntegrationRunService({ ...run, status: 'SUCCEEDED', httpStatus: 200, noNewData: true })
      expect(await openAlerts(HOTEL_REVOKED, 'INTEGRATION_FAILED:reservations')).toHaveLength(1)
      await recordIntegrationRunService({ ...run, status: 'SUCCEEDED', httpStatus: 200 })
      expect(await openAlerts(HOTEL_REVOKED, 'INTEGRATION_FAILED:reservations')).toHaveLength(0)
    })

    it('運用中のTLは、別施設・別料金グループ・古い再送・PMSの成功で回復したことにしない', async () => {
      const { checkSiteControllerWatchService, RULE_TL_CAPTURE_STALE } = await import('../services/siteControllerWatchService.js')
      const { config } = await import('../lib/config.js')
      const now = new Date()
      const old = new Date(now.getTime() - (config.INTEGRATION_STALE_HOURS + 1) * 3_600_000)
      const title = 'TLリンカーンの料金ランクが届いていません'
      const otherTenant = `${PREFIX}-other-tenant`
      const otherHotel = `${PREFIX}-other-hotel`
      await prisma.tenant.create({ data: { id: otherTenant, code: otherTenant, name: '別テナント' } })
      await prisma.hotel.create({ data: { id: otherHotel, tenantId: otherTenant, name: '別施設', scRateGroupCode: 'BASE', totalRooms: 50 } })

      await prisma.hotel.updateMany({
        where: { id: { in: [HOTEL_INGEST, HOTEL_REPORT] } },
        data: { scRateGroupCode: 'BASE' },
      })
      const kind = 'SITE_CONTROLLER' as const
      const product = 'TLリンカーン'
      await prisma.hotelIntegration.createMany({ data: [
        { tenantId: TENANT, hotelId: HOTEL_INGEST, kind, product, status: 'ACTIVE', updatedAt: old },
        { tenantId: TENANT, hotelId: HOTEL_REPORT, kind, product, status: 'TESTING', updatedAt: old },
      ] })

      const stayDate = '2026-12-20'
      const capture = {
        runId: 'tl-old-capture', source: 'TL_LINCOLN', capturedAt: old.toISOString(),
        rateGroupCode: 'BASE', stayFrom: stayDate, stayTo: stayDate, complete: true,
        rows: [{ date: stayDate, rankCode: 'A' }],
      }
      const ingest = (payload: typeof capture) => request(app)
        .post('/api/v1/integrations/imports/site-controller-rates')
        .set('Authorization', `Bearer ${keys[HOTEL_INGEST].key}`)
        .send(payload)
      expect((await ingest(capture)).status).toBe(200)
      expect((await ingest({ ...capture, runId: 'tl-fresh-other-group', rateGroupCode: 'OTHER', capturedAt: now.toISOString() })).status).toBe(200)
      await prisma.siteControllerCapture.create({
        data: {
          tenantId: otherTenant, hotelId: otherHotel, runId: 'tl-fresh-other-tenant', source: 'TL_LINCOLN',
          capturedAt: now, rateGroupCode: 'BASE', stayFrom: new Date(stayDate), stayTo: new Date(stayDate),
          hash: 'other', rows: [{ date: stayDate, rankCode: 'B' }],
        },
      })
      await prisma.siteControllerCapture.create({
        data: { tenantId: TENANT, hotelId: HOTEL_INGEST, runId: 'fresh-room', capturedAt: now, roomTypeCode: 'TWN',
          rateGroupCode: 'BASE', stayFrom: new Date(stayDate), stayTo: new Date(stayDate), hash: 'twn', rows: capture.rows },
      })
      const pms = await request(app).post('/api/v1/integrations/imports/otb')
        .set('Authorization', `Bearer ${keys[HOTEL_INGEST].key}`)
        .send({ capturedDate: '2026-11-01', rows: [{ stayDate, roomsBooked: 3 }] })
      expect(pms.status).toBe(200)

      const monitor = () => checkSiteControllerWatchService({ now, notifier: { emails: [], webhookUrl: '' } })
      await monitor()
      const alerts = await openAlerts(HOTEL_INGEST, RULE_TL_CAPTURE_STALE)
      expect(alerts).toHaveLength(1)
      expect(alerts[0].title).toBe(title)
      expect(await openAlerts(HOTEL_REPORT, RULE_TL_CAPTURE_STALE)).toHaveLength(0)
      expect(await openAlerts(otherHotel, RULE_TL_CAPTURE_STALE)).toHaveLength(0)

      const binding = { tenantId: TENANT, hotelId: HOTEL_INGEST, rateGroupCode: 'BASE', roomTypeCode: 'TWN',
        facilityId: 'fixture', facilityName: 'fixture', apiBaseUrl: 'https://example.test', netGroup: 'fixture', plans: ['fixture'] }
      config.TL_OBSERVATION_BINDINGS.push(binding)
      try {
        await monitor()
        expect(await openAlerts(HOTEL_INGEST, RULE_TL_CAPTURE_STALE)).toHaveLength(0)
        binding.roomTypeCode = 'OTHER'
        await monitor()
        expect(await openAlerts(HOTEL_INGEST, RULE_TL_CAPTURE_STALE)).toHaveLength(1)
      } finally {
        config.TL_OBSERVATION_BINDINGS.pop()
      }
      const reopened = await openAlerts(HOTEL_INGEST, RULE_TL_CAPTURE_STALE)
      const replay = await ingest(capture)
      expect(replay.status).toBe(200)
      expect(replay.body.data.duplicate).toBe(true)
      await monitor()
      expect((await openAlerts(HOTEL_INGEST, RULE_TL_CAPTURE_STALE)).map(a => a.id)).toEqual([reopened[0].id])

      expect((await ingest({ ...capture, runId: 'tl-fresh-capture', capturedAt: now.toISOString() })).status).toBe(200)
      await monitor()
      expect(await openAlerts(HOTEL_INGEST, RULE_TL_CAPTURE_STALE)).toHaveLength(0)

      // 設定を運用中に切り替えたが対象データが一度も来ないケースも監視する。
      await prisma.hotelIntegration.update({
        where: { hotelId_kind: { hotelId: HOTEL_REPORT, kind } },
        data: { status: 'ACTIVE', updatedAt: old },
      })
      await monitor()
      expect(await openAlerts(HOTEL_REPORT, RULE_TL_CAPTURE_STALE)).toHaveLength(1)
      await prisma.hotelIntegration.update({
        where: { hotelId_kind: { hotelId: HOTEL_REPORT, kind } },
        data: { status: 'TESTING' },
      })
      await monitor()
      expect(await openAlerts(HOTEL_REPORT, RULE_TL_CAPTURE_STALE)).toHaveLength(0)
    })

    it('保持期間を過ぎた記録は消える', async () => {
      const { purgeOldIntegrationRunsService } = await import('../services/integrationRunService.js')
      const old = await prisma.integrationRun.create({
        data: {
          tenantId: TENANT,
          hotelId: HOTEL_INGEST,
          kind: 'otb',
          status: 'SUCCEEDED',
          createdAt: new Date(Date.now() - 401 * 86_400_000),
        },
      })
      await purgeOldIntegrationRunsService(400)
      expect(await prisma.integrationRun.findUnique({ where: { id: old.id } })).toBeNull()
      expect(await prisma.integrationRun.count({ where: { hotelId: HOTEL_INGEST } })).toBeGreaterThan(0)
    })

    it('保持期間を過ぎた失敗・競合変動アラートは消え、新しいものと届いていないアラートは残る', async () => {
      const { purgeOldIntegrationAlertsService } = await import('../services/integrationRunService.js')
      const oldAt = new Date(Date.now() - 401 * 86_400_000)
      const data = (ruleKey: string, detectedAt: Date, status: 'OPEN' | 'RESOLVED' = 'OPEN') => ({
        tenantId: TENANT,
        hotelId: HOTEL_INGEST,
        severity: 'YELLOW' as const,
        title: '取り込みに失敗しました',
        message: '失敗',
        ruleKey,
        status,
        detectedAt,
        resolvedAt: status === 'RESOLVED' ? detectedAt : null,
      })
      const oldOpen = await prisma.alert.create({ data: data('INTEGRATION_FAILED:otb:2025-11-01', oldAt) })
      const oldResolved = await prisma.alert.create({ data: data('INTEGRATION_FAILED:otb:2025-11-02', oldAt, 'RESOLVED') })
      const oldCompetitorMove = await prisma.alert.create({ data: data('COMPETITOR_PRICE_MOVE:competitor-1:2025-11-01T00:00:00.000Z', oldAt) })
      const recent = await prisma.alert.create({ data: data('INTEGRATION_FAILED:otb:2026-12-01', new Date()) })
      const recentCompetitorMove = await prisma.alert.create({ data: data('COMPETITOR_PRICE_MOVE:competitor-1:2026-12-01T00:00:00.000Z', new Date()) })
      const stale = await prisma.alert.create({ data: data('INTEGRATION_STALE', oldAt) })

      await purgeOldIntegrationAlertsService(400)

      expect(await prisma.alert.findUnique({ where: { id: oldOpen.id } })).toBeNull()
      expect(await prisma.alert.findUnique({ where: { id: oldResolved.id } })).toBeNull()
      expect(await prisma.alert.findUnique({ where: { id: oldCompetitorMove.id } })).toBeNull()
      expect(await prisma.alert.findUnique({ where: { id: recent.id } })).not.toBeNull()
      expect(await prisma.alert.findUnique({ where: { id: recentCompetitorMove.id } })).not.toBeNull()
      expect(await prisma.alert.findUnique({ where: { id: stale.id } })).not.toBeNull()
      await prisma.alert.deleteMany({ where: { id: { in: [recent.id, recentCompetitorMove.id, stale.id] } } })
    })
  })
  it('DGAP実行の失敗も施設別のDGAP宛先へ通知する', async () => {
    const { recordIntegrationRunService } = await import('../services/integrationRunService.js')
    const { mailer } = await import('../lib/mailer.js')
    const { config } = await import('../lib/config.js')
    const memory = mailer as unknown as { sent: Array<{ to: string }> }
    const hotelId = `${PREFIX}-hotel-dgap-agent`
    const generic = 'generic-ops@example.test'
    const recipients = ['dgap-ops-a@example.test', 'dgap-ops-b@example.test']
    const originalEmails = [...config.INTEGRATION_ALERT_EMAILS]
    const before = memory.sent.length
    await prisma.hotel.create({ data: { id: hotelId, tenantId: TENANT, name: hotelId, totalRooms: 50 } })
    config.INTEGRATION_ALERT_EMAILS.splice(0, config.INTEGRATION_ALERT_EMAILS.length, generic)
    config.DGAP_SETTINGS.push({ tenantId: TENANT, hotelId, emails: recipients, individualPricing: false })
    try {
      await recordIntegrationRunService({
        tenantId: TENANT,
        hotelId,
        integrationKeyId: null,
        kind: 'agent-report',
        status: 'FAILED',
      }, { notifier: { webhookUrl: '' }, awaitNotify: true })
      expect(memory.sent.slice(before).map((m) => m.to)).toEqual(recipients)
    } finally {
      config.INTEGRATION_ALERT_EMAILS.splice(0, config.INTEGRATION_ALERT_EMAILS.length, ...originalEmails)
      config.DGAP_SETTINGS = config.DGAP_SETTINGS.filter((setting) => setting.hotelId !== hotelId)
      await prisma.hotel.deleteMany({ where: { id: hotelId } })
    }
  })

  it('DGAPの未ログオンを施設別の二宛先に一度だけ通知し復旧時は監視だけ解決', async () => {
    const { recordIntegrationRunService } = await import('../services/integrationRunService.js')
    const { MemoryMailer } = await import('../lib/mailer.js')
    const { config } = await import('../lib/config.js')
    const mailer = new MemoryMailer()
    const recipients = ['ops-a@example.test','ops-b@example.test']
    const report = (status: 'ABORTED' | 'SUCCEEDED') => recordIntegrationRunService({
      tenantId: TENANT, hotelId: HOTEL_REPORT, integrationKeyId: keys[HOTEL_REPORT].id,
      kind: 'dgap-logon', status,
    }, { notifier: { mailer }, awaitNotify: true })
    config.DGAP_SETTINGS.push({ tenantId: TENANT, hotelId: HOTEL_REPORT, emails: recipients, individualPricing: false })
    try {
      await Promise.all([report('ABORTED'), report('ABORTED')])
      expect(mailer.sent.map(m => m.to)).toEqual(recipients)
      expect((await report('SUCCEEDED')).failedResolved).toBe(1)
    } finally { config.DGAP_SETTINGS.pop() }
  })

})
