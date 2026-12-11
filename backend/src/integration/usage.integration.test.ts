import { createHmac } from 'node:crypto'
import { beforeAll, afterAll, describe, expect, it } from 'vitest'
import request from 'supertest'
import { PrismaClient } from '@prisma/client'
import type { Express } from 'express'
import { generateAccessToken, hashPassword } from '../lib/auth.js'

const suite = process.env.DATABASE_URL ? describe : describe.skip
const KEY = process.env.OPERATIONS_USAGE_KEY ?? ''

suite('production usage telemetry', () => {
  const prefix = `usage-qa-${Date.now()}-`
  const tenantA = `${prefix}a`
  const tenantB = `${prefix}b`
  const trialTenant = `${prefix}trial`
  const hotelA = `${prefix}hotel-a`
  const hotelB = `${prefix}hotel-b`
  const hotelTrial = `${prefix}hotel-trial`
  let db: PrismaClient
  let app: Express
  let operatorToken = ''
  let platformToken = ''
  let operatorId = ''
  let boundaryAt = new Date()

  function signed(path: string, body: Record<string, unknown>, time = String(Date.now())) {
    const serialized = JSON.stringify(body)
    const signature = createHmac('sha256', KEY).update(`${time}\nPOST\n${path}\n${serialized}`).digest('hex')
    return request(app)
      .post(path)
      .set('x-usage-time', time)
      .set('x-usage-signature', signature)
      .send(body)
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as Express
    db = new PrismaClient()
    const password = await hashPassword('qa-local-only')
    await db.tenant.createMany({
      data: [
        { id: tenantA, code: tenantA, name: 'QA顧客A' },
        { id: tenantB, code: tenantB, name: 'QA顧客B' },
        { id: trialTenant, code: trialTenant, name: 'QAトライアル', trialKind: 'PROSPECT_HOTEL' },
      ],
    })
    await db.hotel.createMany({
      data: [
        { id: hotelA, tenantId: tenantA, name: 'QAホテルA', totalRooms: 10 },
        { id: hotelB, tenantId: tenantB, name: 'QAホテルB', totalRooms: 10 },
        { id: hotelTrial, tenantId: trialTenant, name: 'QAトライアルホテル', totalRooms: 10 },
      ],
    })
    const operator = await db.user.create({
      data: {
        email: `${prefix}operator@example.test`,
        password,
        name: '利用者A',
        role: 'OPERATOR',
        tenantId: tenantA,
        hotelId: hotelA,
      },
    })
    const other = await db.user.create({
      data: {
        email: `${prefix}other@example.test`,
        password,
        name: '利用者B',
        role: 'OPERATOR',
        tenantId: tenantB,
        hotelId: hotelB,
      },
    })
    const trialUser = await db.user.create({
      data: {
        email: `${prefix}trial@example.test`,
        password,
        name: 'トライアル利用者',
        role: 'OPERATOR',
        tenantId: trialTenant,
        hotelId: hotelTrial,
      },
    })
    const platform = await db.user.create({
      data: { email: `${prefix}platform@example.test`, password, name: '運営', role: 'PLATFORM_ADMIN' },
    })
    operatorId = operator.id
    operatorToken = generateAccessToken(operator)
    platformToken = generateAccessToken(platform)
    const now = new Date()
    boundaryAt = new Date(now.getTime() - 2 * 86400000)
    boundaryAt.setUTCHours(16, 30, 0, 0)
    await db.auditLog.createMany({
      data: [
        {
          tenantId: tenantA,
          userId: operator.id,
          action: 'USAGE',
          entity: 'Usage:view_dashboard',
          entityId: hotelA,
          createdAt: now,
        },
        {
          tenantId: tenantA,
          userId: operator.id,
          action: 'USAGE',
          entity: 'Usage:view_reports',
          entityId: hotelA,
          createdAt: boundaryAt,
        },
        {
          tenantId: tenantB,
          userId: other.id,
          action: 'USAGE',
          entity: 'Usage:chat_completed',
          entityId: hotelB,
          createdAt: now,
        },
        {
          tenantId: trialTenant,
          userId: trialUser.id,
          action: 'USAGE',
          entity: 'Usage:view_dashboard',
          entityId: hotelTrial,
          createdAt: now,
        },
        {
          tenantId: tenantA,
          userId: operator.id,
          action: 'USAGE',
          entity: 'Usage:view_analysis',
          entityId: hotelA,
          createdAt: new Date(now.getTime() - 100 * 86400000),
        },
        {
          tenantId: tenantA,
          userId: operator.id,
          action: 'LOGIN',
          entity: 'User',
          entityId: operator.id,
          createdAt: new Date(now.getTime() - 100 * 86400000),
        },
      ],
    })
  })

  afterAll(async () => {
    if (!db) return
    const users = await db.user.findMany({ where: { email: { startsWith: prefix } }, select: { id: true } })
    await db.auditLog.deleteMany({
      where: { OR: [{ tenantId: { startsWith: prefix } }, { userId: { in: users.map((user) => user.id) } }] },
    })
    await db.user.deleteMany({ where: { email: { startsWith: prefix } } })
    await db.tenant.deleteMany({ where: { id: { startsWith: prefix } } })
    await db.$disconnect()
  })

  it('records only fixed authenticated hotel events inside the tenant', async () => {
    const okResponse = await request(app)
      .post('/api/v1/usage')
      .set('Authorization', `Bearer ${operatorToken}`)
      .send({ hotelId: hotelA, event: 'pricing_saved' })
    expect(okResponse.status, JSON.stringify(okResponse.body)).toBe(200)
    expect(
      await db.auditLog.count({
        where: { tenantId: tenantA, userId: operatorId, action: 'USAGE', entity: 'Usage:pricing_saved', entityId: hotelA },
      }),
    ).toBe(1)
    expect(
      await db.auditLog.count({
        where: { tenantId: tenantA, action: 'USAGE', entity: 'UsageMeasurement', entityId: tenantA },
      }),
    ).toBe(1)
    await request(app).post('/api/v1/usage').set('Authorization', `Bearer ${operatorToken}`).send({ hotelId: hotelA, event: 'view_pricing' })
    expect(
      await db.auditLog.count({
        where: { tenantId: tenantA, action: 'USAGE', entity: 'UsageMeasurement', entityId: tenantA },
      }),
    ).toBe(1)

    expect(
      (
        await request(app)
          .post('/api/v1/usage')
          .set('Authorization', `Bearer ${operatorToken}`)
          .send({ hotelId: hotelA, event: 'free_text' })
      ).status,
    ).toBe(400)
    expect(
      (
        await request(app)
          .post('/api/v1/usage')
          .set('Authorization', `Bearer ${operatorToken}`)
          .send({ hotelId: hotelB, event: 'view_dashboard' })
      ).status,
    ).toBe(403)
    expect((await request(app).post('/api/v1/usage').send({ hotelId: hotelA, event: 'view_dashboard' })).status).toBe(401)

    const platformBefore = await db.auditLog.count({ where: { action: 'USAGE', entity: 'Usage:view_settings', entityId: hotelA } })
    const platformResponse = await request(app)
      .post('/api/v1/usage')
      .set('Authorization', `Bearer ${platformToken}`)
      .send({ hotelId: hotelA, event: 'view_settings' })
    expect(platformResponse.status).toBe(200)
    expect(await db.auditLog.count({ where: { action: 'USAGE', entity: 'Usage:view_settings', entityId: hotelA } })).toBe(platformBefore)
  })

  it('serves signed operations reports with platform and agency scopes', async () => {
    expect((await request(app).post('/api/v1/operations-usage/report').send({ actorId: 'platform', role: 'PLATFORM_ADMIN' })).status).toBe(401)
    const oldTime = String(Date.now() - 31_000)
    expect((await signed('/api/v1/operations-usage/report', { actorId: 'platform', role: 'PLATFORM_ADMIN' }, oldTime)).status).toBe(401)

    const platform = await signed('/api/v1/operations-usage/report', { actorId: 'platform', role: 'PLATFORM_ADMIN' })
    expect(platform.status, JSON.stringify(platform.body)).toBe(200)
    expect(platform.body.data.source).toBe('customer')
    expect(platform.body.data.accounts.some((a: { tenantId?: string }) => a.tenantId === tenantA)).toBe(true)
    expect(platform.body.data.accounts.some((a: { tenantId?: string }) => a.tenantId === tenantB)).toBe(true)
    expect(platform.body.data.accounts.some((a: { tenantId?: string }) => a.tenantId === trialTenant)).toBe(false)
    const operatorAccount = platform.body.data.accounts.find((a: { userId?: string }) => a.userId === operatorId)
    expect(operatorAccount.userName).toBe('利用者A')
    expect(operatorAccount.days.some((d: { counts: Record<string, number> }) => d.counts.view_dashboard === 1)).toBe(true)
    const boundaryJstDay = new Date(boundaryAt.getTime() + 9 * 3600000).toISOString().slice(0, 10)
    expect(boundaryJstDay).not.toBe(boundaryAt.toISOString().slice(0, 10))
    expect(
      operatorAccount.days.some(
        (d: { day: string; counts: Record<string, number> }) => d.day === boundaryJstDay && d.counts.view_reports === 1,
      ),
    ).toBe(true)

    const agency = await signed('/api/v1/operations-usage/report', { actorId: 'agency-1', role: 'AGENCY', tenantIds: [tenantA] })
    expect(agency.status, JSON.stringify(agency.body)).toBe(200)
    expect(agency.body.data.accounts.some((a: { tenantId?: string }) => a.tenantId === tenantA)).toBe(true)
    expect(agency.body.data.accounts.some((a: { tenantId?: string }) => a.tenantId === tenantB)).toBe(false)

    const empty = await signed('/api/v1/operations-usage/report', { actorId: 'agency-1', role: 'AGENCY', tenantIds: [] })
    expect(empty.status).toBe(200)
    expect(empty.body.data.accounts).toEqual([])

    expect((await signed('/api/v1/operations-usage/report', { actorId: 'agency-1', role: 'AGENCY' })).status).toBe(400)
  })

  it('exposes tenant catalog only to signed platform scope and platform usage only to platform users', async () => {
    const tenants = await signed('/api/v1/operations-usage/tenants', { actorId: 'platform', role: 'PLATFORM_ADMIN' })
    expect(tenants.status, JSON.stringify(tenants.body)).toBe(200)
    expect(tenants.body.data.some((t: { id: string }) => t.id === tenantA)).toBe(true)
    expect(tenants.body.data.some((t: { id: string }) => t.id === tenantB)).toBe(true)
    expect(tenants.body.data.some((t: { id: string }) => t.id === trialTenant)).toBe(false)
    expect((await signed('/api/v1/operations-usage/tenants', { actorId: 'agency-1', role: 'AGENCY', tenantIds: [tenantA] })).status).toBe(403)

    const platformUsage = await request(app).get('/api/v1/platform/usage').set('Authorization', `Bearer ${platformToken}`)
    expect(platformUsage.status).toBe(200)
    expect(platformUsage.body.data.source).toBe('customer')
    expect((await request(app).get('/api/v1/platform/usage').set('Authorization', `Bearer ${operatorToken}`)).status).toBe(403)
  })

  it('purges usage telemetry independently and preserves the measurement start', async () => {
    const { purgeOldUsageEventsService, getUsageReportService } = await import('../services/usageService.js')
    const { purgeOldAuditLogsService } = await import('../services/auditService.js')
    const fortyFiveDaysAgo = new Date(Date.now() - 45 * 86400000)
    await db.auditLog.create({
      data: {
        tenantId: tenantA,
        userId: operatorId,
        action: 'USAGE',
        entity: 'Usage:view_ai-summary',
        entityId: hotelA,
        createdAt: fortyFiveDaysAgo,
      },
    })

    await purgeOldAuditLogsService(30)
    expect(
      await db.auditLog.count({
        where: { tenantId: tenantA, action: 'LOGIN', entity: 'User', entityId: operatorId },
      }),
    ).toBe(0)
    expect(
      await db.auditLog.count({
        where: { tenantId: tenantA, action: 'USAGE', entity: 'Usage:view_ai-summary', entityId: hotelA },
      }),
    ).toBe(1)

    const result = await purgeOldUsageEventsService()
    expect(result.deleted).toBeGreaterThanOrEqual(1)
    expect(
      await db.auditLog.count({
        where: { tenantId: tenantA, action: 'USAGE', entity: 'Usage:view_analysis', entityId: hotelA },
      }),
    ).toBe(0)
    expect(
      await db.auditLog.count({
        where: { tenantId: tenantA, action: 'USAGE', entity: 'Usage:view_ai-summary', entityId: hotelA },
      }),
    ).toBe(1)
    expect(
      await db.auditLog.count({
        where: { tenantId: tenantA, action: 'USAGE', entity: 'Usage:view_dashboard', entityId: hotelA },
      }),
    ).toBe(1)

    const marker = await db.auditLog.findFirst({
      where: { tenantId: tenantA, action: 'USAGE', entity: 'UsageMeasurement', entityId: tenantA },
      orderBy: { createdAt: 'asc' },
    })
    expect(marker).toBeTruthy()
    await db.auditLog.deleteMany({ where: { tenantId: tenantA, action: 'USAGE', entity: { startsWith: 'Usage:' } } })
    const report = await getUsageReportService([tenantA])
    expect(report.startedAt).toBe(marker!.createdAt.toISOString())
  })
})
