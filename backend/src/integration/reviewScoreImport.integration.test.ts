import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { createHash } from 'node:crypto'

// 口コミ評価点の取り込み（F-ANA-04 / R-4-4）の統合テスト。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス rstest）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'rstest'
const TENANT_A = `${PREFIX}-tenant-a`
const TENANT_B = `${PREFIX}-tenant-b`
const HOTEL_A = `${PREFIX}-hotel-a`
const HOTEL_B = `${PREFIX}-hotel-b`
const PASSWORD = 'Test1234'
const EMAILS = {
  manager: `${PREFIX}-manager@example.com`,
  operator: `${PREFIX}-operator@example.com`,
  otherManager: `${PREFIX}-manager-b@example.com`,
}
const KEY = `rsk_${'b'.repeat(43)}`

const dateOnly = (iso: string) => new Date(`${iso}T00:00:00Z`)

describeIntegration('口コミ評価点の取り込み（R-4-4）', () => {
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
    request(app).post('/api/v1/imports/review-scores').set('Authorization', `Bearer ${token}`).send(body)

  const rowsInDb = () => prisma.reviewScore.findMany({ where: { hotelId: HOTEL_A }, orderBy: [{ capturedAt: 'asc' }, { source: 'asc' }] })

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
    await prisma.integrationKey.create({
      data: {
        tenantId: TENANT_A,
        hotelId: HOTEL_A,
        name: '取得PC',
        keyPrefix: KEY.slice(0, 12),
        keyHash: createHash('sha256').update(KEY).digest('hex'),
      },
    })
    await prisma.user.createMany({
      data: [
        { email: EMAILS.manager, password, name: 'm', role: 'MANAGER', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.operator, password, name: 'o', role: 'OPERATOR', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.otherManager, password, name: 'b', role: 'MANAGER', tenantId: TENANT_B, hotelId: HOTEL_B },
      ],
    })
    for (const [key, email] of Object.entries(EMAILS)) {
      const res = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })
      tokens[key] = res.body.data.tokens.accessToken
    }
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('オペレーターと他テナントのマネージャーは取り込めない', async () => {
    const body = { hotelId: HOTEL_A, rows: [{ capturedDate: '2026-08-01', source: 'rakuten', score: 4.2 }] }
    expect((await post(tokens.operator, body)).status).toBe(403)
    expect((await post(tokens.otherManager, body)).status).toBe(403)
  })

  it('dryRun は件数だけ返して書き込まない', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      dryRun: true,
      rows: [{ capturedDate: '2026-08-01', source: 'rakuten', score: 4.2, reviewCount: 100 }],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data).toMatchObject({ dryRun: true, total: 1, created: 1, updated: 0, startDate: '2026-08-01', endDate: '2026-08-01' })
    expect(await rowsInDb()).toHaveLength(0)
  })

  it('dryRun の綴り違いや行の知らない項目を黙って無視しない', async () => {
    const outer = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ capturedDate: '2026-08-10', source: 'rakuten', score: 4.2 }],
      dryrun: true,
    })
    expect(outer.status, JSON.stringify(outer.body)).toBe(400)

    const row = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ capturedDate: '2026-08-10', source: 'rakuten', score: 4.2, reviewsCount: 100 }],
    })
    expect(row.status, JSON.stringify(row.body)).toBe(400)
    expect(await prisma.reviewScore.count({ where: { hotelId: HOTEL_A, capturedAt: dateOnly('2026-08-01') } })).toBe(0)
  })

  it('取得日を月初にそろえ、取得元の大小文字をそろえて上書きする', async () => {
    const first = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { capturedDate: '2026-08-20', source: 'Rakuten', score: 4.2, reviewCount: 100 },
        { capturedDate: '2026-09-01', source: 'google', score: 4.05, reviewCount: 200 },
      ],
    })
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.data).toMatchObject({ created: 2, updated: 0 })

    const second = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ capturedDate: '2026-08-05', source: 'rakuten', score: 4.31 }],
    })
    expect(second.status, JSON.stringify(second.body)).toBe(200)
    expect(second.body.data).toMatchObject({ created: 0, updated: 1 })

    const saved = await rowsInDb()
    expect(saved).toHaveLength(2)
    expect(saved.find((r) => r.source === 'rakuten')).toMatchObject({ capturedAt: dateOnly('2026-08-01'), score: 4.31, reviewCount: 100 })
    const audit = await prisma.auditLog.findFirst({ where: { tenantId: TENANT_A, entity: 'ReviewScore' }, orderBy: { createdAt: 'desc' } })
    expect(audit?.newValue).toMatchObject({ import: 'review-scores', total: 1, updated: 1 })
  })

  it('取り込みがロックを待っている間に同じ評価点が作られても作成・更新件数がずれない', async () => {
    const { importReviewScoresService } = await import('../services/reviewScoreImportService.js')
    const input = {
      hotelId: HOTEL_A,
      rows: [{ capturedDate: '2026-07-20', source: 'race', score: 4.4 }],
    }
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('review-score-import'), hashtext(${HOTEL_A}))`
      lockAcquired()
      await release
    })
    await acquired

    const importing = importReviewScoresService(input)
    for (let i = 0; i < 100; i++) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('review-score-import')
          AND objid = hashtext(${HOTEL_A})
          AND NOT granted
      `
      if (waiting.length > 0) break
      if (i === 99) throw new Error('口コミ評価点取り込みがロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await prisma.reviewScore.create({
      data: {
        tenantId: TENANT_A,
        hotelId: HOTEL_A,
        source: 'race',
        capturedAt: dateOnly('2026-07-01'),
        score: 4.1,
      },
    })
    releaseLock()
    const result = await importing
    await lockTx

    expect(result).toMatchObject({ total: 1, created: 0, updated: 1 })
  })

  it('口コミ件数を null で送ると消し、送らなければ残す', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ capturedDate: '2026-08-01', source: 'rakuten', score: 4.31, reviewCount: null }],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect((await rowsInDb()).find((r) => r.source === 'rakuten')).toMatchObject({ reviewCount: null })
  })

  it('同じ月・取得元の重複と未来の月は1行も書き込まない', async () => {
    const before = await rowsInDb()
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { capturedDate: '2026-10-01', source: 'rakuten', score: 4.2 },
        { capturedDate: '2026-10-20', source: 'RAKUTEN', score: 4.3 },
        { capturedDate: '2099-01-01', source: 'google', score: 4.0 },
      ],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'rows.1.source' }),
        expect.objectContaining({ field: 'rows.2.capturedDate' }),
      ])
    )
    expect(await rowsInDb()).toEqual(before)
  })

  it('範囲外の評価点は zod で止まる', async () => {
    for (const score of [0, 5.1]) {
      const res = await post(tokens.manager, { hotelId: HOTEL_A, rows: [{ capturedDate: '2026-08-01', source: 'rakuten', score }] })
      expect(res.status).toBe(400)
    }
  })

  it('分析APIは新しい行が50件を超えても更新の止まった取得元を返す', async () => {
    const rows = []
    for (let i = 0; i < 55; i++) {
      rows.push({
        tenantId: TENANT_A,
        hotelId: HOTEL_A,
        source: 'busy',
        score: 4.0,
        capturedAt: new Date(Date.UTC(2022, i, 1)),
      })
    }
    rows.push({ tenantId: TENANT_A, hotelId: HOTEL_A, source: 'legacy', score: 3.8, capturedAt: dateOnly('2020-01-01') })
    await prisma.reviewScore.createMany({ data: rows })

    const res = await request(app).get(`/api/v1/analysis/reviews?hotelId=${HOTEL_A}`).set('Authorization', `Bearer ${tokens.manager}`)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const sources = new Set((res.body.data as Array<{ source: string }>).map((r) => r.source))
    expect(sources.has('busy')).toBe(true)
    expect(sources.has('legacy')).toBe(true)
  })

  it('連携キーの受け口でも同じ契約で取り込み、受信記録と監査ログに残る', async () => {
    const res = await request(app)
      .post('/api/v1/integrations/imports/review-scores')
      .set('Authorization', `Bearer ${KEY}`)
      .send({ rows: [{ capturedDate: '2026-09-15', source: 'jalan', score: 4.12, reviewCount: 80 }] })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const saved = await prisma.reviewScore.findFirstOrThrow({ where: { hotelId: HOTEL_A, source: 'jalan' } })
    expect(saved).toMatchObject({ tenantId: TENANT_A, capturedAt: dateOnly('2026-09-01'), score: 4.12, reviewCount: 80 })

    const run = await prisma.integrationRun.findFirst({ where: { hotelId: HOTEL_A, kind: 'review-scores' }, orderBy: { createdAt: 'desc' } })
    expect(run).toMatchObject({ status: 'SUCCEEDED', rowCount: 1 })
    const audit = await prisma.auditLog.findFirst({ where: { tenantId: TENANT_A, entity: 'ReviewScore', entityId: HOTEL_A }, orderBy: { createdAt: 'desc' } })
    expect(audit?.newValue).toMatchObject({ import: 'review-scores', via: 'integration-key' })
  })
})
