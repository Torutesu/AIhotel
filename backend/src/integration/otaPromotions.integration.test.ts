import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'

// OTA 販促（c分析06）の統合テスト。
// - 画面からの登録は MANAGER 以上。前年の同じ名前の販促から前年の参加を出す
// - 取得 PC からの取り込みはチャネル＋販促番号で更新し、OTA ごとの取得の結果（失敗・パスワードの期限）を残す
// - 画面の「更新」ボタンの依頼は GET /integrations/status で取得 PC に渡り、取り込みで消える
// - 他のテナントの販促は見えない
// DATABASE_URL が無ければスキップする。データはプレフィクス otatest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'otatest'
const PASSWORD = 'Test123456'
const TENANT = `${PREFIX}-tenant`
const OTHER_TENANT = `${PREFIX}-other`
const HOTEL = `${PREFIX}-hotel`
const OTHER_HOTEL = `${PREFIX}-other-hotel`
const MANAGER = `${PREFIX}-manager@example.com`
const OPERATOR = `${PREFIX}-operator@example.com`
const ADMIN = `${PREFIX}-admin@example.com`
const OTHER_ADMIN = `${PREFIX}-other-admin@example.com`

describeIntegration('OTA 販促', () => {
  let app: Express
  let prisma: PrismaClient
  let importOtaPromotions: typeof import('../services/otaPromotionService.js').importOtaPromotionsService
  const tokens: Record<string, string> = {}

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({ where: { OR: [{ tenantId: { startsWith: PREFIX } }, { userId: { in: users.map((u) => u.id) } }] } })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
  }
  const login = async (email: string) =>
    (await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })).body.data.tokens.accessToken as string
  const auth = (who: string) => ({ Authorization: `Bearer ${tokens[who]}` })

  async function holdOtaAccountWriteLock() {
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ota-account-write'), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])
    return { lockTx, releaseLock }
  }

  async function waitForOtaAccountWriteWaiter() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('ota-account-write')
          AND objid = hashtext(${HOTEL})
          AND NOT granted
      `
      if (waiting.length > 0) return
      if (attempt === 99) throw new Error('OTAアカウントの書き込みがロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  async function holdOtaPromotionWriteLock() {
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ota-promotion-write'), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])
    return { lockTx, releaseLock }
  }

  async function waitForOtaPromotionWriteWaiter() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('ota-promotion-write')
          AND objid = hashtext(${HOTEL})
          AND NOT granted
      `
      if (waiting.length > 0) return
      if (attempt === 99) throw new Error('販促の書き込みがロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    ;({ importOtaPromotionsService: importOtaPromotions } = await import('../services/otaPromotionService.js'))
    prisma = new PrismaClient()
    await cleanup()
    await prisma.tenant.createMany({ data: [{ id: TENANT, code: TENANT, name: 'テナント' }, { id: OTHER_TENANT, code: OTHER_TENANT, name: '別' }] })
    await prisma.hotel.createMany({
      data: [
        { id: HOTEL, tenantId: TENANT, name: 'ホテル', totalRooms: 100 },
        { id: OTHER_HOTEL, tenantId: OTHER_TENANT, name: '別ホテル', totalRooms: 50 },
      ],
    })
    const password = await bcrypt.hash(PASSWORD, 10)
    await prisma.user.createMany({
      data: [
        { email: MANAGER, password, name: 'マネージャー', role: 'MANAGER', tenantId: TENANT },
        { email: OPERATOR, password, name: 'オペレーター', role: 'OPERATOR', tenantId: TENANT },
        { email: ADMIN, password, name: '管理者', role: 'ADMIN', tenantId: TENANT },
        { email: OTHER_ADMIN, password, name: '別の管理者', role: 'ADMIN', tenantId: OTHER_TENANT },
      ],
    })
    tokens.manager = await login(MANAGER)
    tokens.operator = await login(OPERATOR)
    tokens.admin = await login(ADMIN)
    tokens.other = await login(OTHER_ADMIN)
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('画面から販促を登録し、前年の同じ名前の販促から前年の参加を出す', async () => {
    const base = { hotelId: HOTEL, channel: '楽天トラベル', startDate: '2029-12-01', endDate: '2029-12-10', participation: 'JOINED' }
    const denied = await request(app).post('/api/v1/settings/ota-promotions').set(auth('operator')).send({ ...base, name: '楽天スーパーSALE 2029' })
    expect(denied.status).toBe(403)
    const last = await request(app).post('/api/v1/settings/ota-promotions').set(auth('manager')).send({ ...base, name: '楽天スーパーSALE 2029' })
    expect(last.status, JSON.stringify(last.body)).toBe(201)
    const bad = await request(app)
      .post('/api/v1/settings/ota-promotions')
      .set(auth('manager'))
      .send({ ...base, name: 'x', startDate: '2030-12-10', endDate: '2030-12-01' })
    expect(bad.status).toBe(400)
    const now = await request(app)
      .post('/api/v1/settings/ota-promotions')
      .set(auth('manager'))
      .send({ ...base, name: '楽天スーパーSALE 2030', startDate: '2030-12-02', endDate: '2030-12-11', deadline: '2030-11-01', stayStartDate: '2030-12-02', stayEndDate: '2031-01-31', participation: 'UNDECIDED', soldRooms: 12, sales: 240000, cost: 24000 })
    expect(now.status).toBe(201)

    const list = await request(app).get('/api/v1/settings/ota-promotions').query({ hotelId: HOTEL, from: '2030-01-01' }).set(auth('operator'))
    expect(list.status).toBe(200)
    expect(list.body.data).toHaveLength(1)
    expect(list.body.data[0]).toMatchObject({
      name: '楽天スーパーSALE 2030',
      participation: 'UNDECIDED',
      lastYearParticipation: 'JOINED',
      lastYearSource: 'matched',
      soldRooms: 12,
      sales: 240000,
      fromOta: false,
      stayStartDate: '2030-12-02',
    })

    const id = now.body.data.id
    const updated = await request(app)
      .put(`/api/v1/settings/ota-promotions/${id}`)
      .set(auth('manager'))
      .send({ ...base, name: '楽天スーパーSALE 2030', startDate: '2030-12-02', endDate: '2030-12-11', participation: 'DECLINED' })
    expect(updated.status).toBe(200)
    expect(updated.body.data.participation).toBe('DECLINED')
  })

  it('取得 PC から販促と OTA ごとの取得結果を取り込み、取り直しの依頼を受け渡す', async () => {
    const key = (await request(app).post('/api/v1/settings/integration-keys').set(auth('admin')).send({ hotelId: HOTEL, name: '取得PC' })).body.data.key as string
    const account = await request(app).put('/api/v1/settings/ota-accounts').set(auth('manager')).send({ hotelId: HOTEL, channel: 'じゃらん', facilityId: 'J-1' })
    expect(account.status, JSON.stringify(account.body)).toBe(201)
    const refresh = await request(app).post(`/api/v1/settings/ota-accounts/${account.body.data.id}/refresh`).query({ hotelId: HOTEL }).set(auth('manager'))
    expect(refresh.status).toBe(200)
    const status = await request(app).get('/api/v1/integrations/status').set('Authorization', `Bearer ${key}`)
    expect(status.body.data.otaRefreshRequests).toEqual(['じゃらん'])

    const promo = { name: 'じゃらん冬クーポン', channel: 'じゃらん', startDate: '2030-12-01', endDate: '2030-12-31', participation: 'JOINED' }
    const send = (body: object) => request(app).post('/api/v1/integrations/imports/ota-promotions').set('Authorization', `Bearer ${key}`).send(body)
    for (const dryRun of [true, false]) {
      for (const account of [{channel:'じゃらん',status:'FAILED'}, {channel:'別',status:'OK'},
          {channel:'じゃらん',status:'OK',facilityId:'J-2'}]) {
        const denied = await send({dryRun, rows:[{...promo,externalCode:'C1'}],accounts:[account]})
        expect(denied.status).toBe(400)
      }
    }
    const first = await send({
      rows: [{ ...promo, sales: 5000, cost: 500, soldRooms: 4, externalCode: 'C1', redeemed: 30 }],
      accounts: [
        { channel: 'じゃらん', status: 'OK', passwordExpiresOn: '2031-03-01' },
        { channel: '一休.com', status: 'FAILED', message: 'パスワードの更新が必要です' },
      ],
    })
    expect(first.status, JSON.stringify(first.body)).toBe(200)
    expect(first.body.data).toMatchObject({ total: 1, created: 1, updated: 0, failedChannels: ['一休.com'] })
    const second = await send({ rows: [{ ...promo, externalCode: 'C1', redeemed: 45 }] })
    expect(second.body.data).toMatchObject({ created: 0, updated: 1 })
    const partial = await send({rows:[{name:promo.name,channel:promo.channel,startDate:promo.startDate,
      endDate:promo.endDate,externalCode:'C1',cost:0,soldRooms:null}]})
    expect(partial.status).toBe(200)
    const dup = await send({ rows: [{ ...promo, externalCode: 'X' }, { ...promo, externalCode: 'X' }] })
    expect(dup.status).toBe(400)

    const after = await request(app).get('/api/v1/integrations/status').set('Authorization', `Bearer ${key}`)
    expect(after.body.data.otaRefreshRequests).toEqual([])
    const accounts = await request(app).get('/api/v1/settings/ota-accounts').query({ hotelId: HOTEL }).set(auth('operator'))
    expect(accounts.body.data.map((a: { channel: string; status: string }) => [a.channel, a.status])).toEqual([
      ['じゃらん', 'OK'],
      ['一休.com', 'FAILED'],
    ])
    expect(accounts.body.data[0]).toMatchObject({ facilityId: 'J-1', passwordExpiresOn: '2031-03-01' })
    expect(accounts.body.data[1].message).toBe('パスワードの更新が必要です')

    const list = await request(app).get('/api/v1/settings/ota-promotions').query({ hotelId: HOTEL, from: '2030-01-01' }).set(auth('operator'))
    const imported = list.body.data.find((p: { name: string }) => p.name === 'じゃらん冬クーポン')
    expect(imported).toMatchObject({ sales:5000, cost:0, soldRooms:null, participation:'JOINED', redeemed: 45, fromOta: true, lastYearParticipation: 'NONE' })
    // OTA から取り込んだ販促は画面で直さない
    const edit = await request(app).put(`/api/v1/settings/ota-promotions/${imported.id}`).set(auth('manager')).send({ hotelId: HOTEL, ...promo })
    expect(edit.status).toBe(400)
    const runs = await prisma.integrationRun.findMany({ where: { hotelId: HOTEL, kind: 'ota-promotions' } })
    expect(runs.length).toBeGreaterThanOrEqual(2)

    // 取り込みの途中で押し直した「更新」は、その取り込みでは消さない。
    // 未来の時刻は「この取り込みが始まったあとの依頼」を簡単に再現するためのもの
    const duringImport = new Date(Date.now() + 60_000)
    await prisma.otaAccount.update({ where: { hotelId_channel: { hotelId: HOTEL, channel: 'じゃらん' } }, data: { refreshRequestedAt: duringImport } })
    const again = await send({ rows: [], accounts: [{ channel: 'じゃらん', status: 'OK' }] })
    expect(again.status, JSON.stringify(again.body)).toBe(200)
    const requested = await prisma.otaAccount.findUniqueOrThrow({ where: { hotelId_channel: { hotelId: HOTEL, channel: 'じゃらん' } }, select: { refreshRequestedAt: true } })
    expect(requested.refreshRequestedAt?.toISOString()).toBe(duringImport.toISOString())

    // 取り込み要求を受けてから既存データを読んでいる間に押された「更新」も消さない
    await prisma.otaAccount.update({ where: { hotelId_channel: { hotelId: HOTEL, channel: 'じゃらん' } }, data: { refreshRequestedAt: null } })
    const servicePrisma = (await import('../lib/prisma.js')).prisma
    const findFirst = servicePrisma.hotel.findFirst
    let enteredRead!: () => void
    const reading = new Promise<void>((resolve) => {
      enteredRead = resolve
    })
    const hotelReadSpy = vi.spyOn(servicePrisma.hotel, 'findFirst').mockImplementationOnce((async (args?: unknown) => {
      enteredRead()
      await new Promise((resolve) => setTimeout(resolve, 50))
      return findFirst.call(servicePrisma.hotel, args as never)
    }) as typeof servicePrisma.hotel.findFirst)
    try {
      const importing = send({ rows: [], accounts: [{ channel: 'じゃらん', status: 'OK' }] }).then((response) => response)
      await reading
      const pressed = await request(app).post(`/api/v1/settings/ota-accounts/${account.body.data.id}/refresh`).query({ hotelId: HOTEL }).set(auth('manager'))
      expect(pressed.status, JSON.stringify(pressed.body)).toBe(200)
      const importedWhileReading = await importing
      expect(importedWhileReading.status, JSON.stringify(importedWhileReading.body)).toBe(200)
      const kept = await prisma.otaAccount.findUniqueOrThrow({ where: { hotelId_channel: { hotelId: HOTEL, channel: 'じゃらん' } }, select: { refreshRequestedAt: true } })
      expect(kept.refreshRequestedAt).not.toBeNull()
    } finally {
      hotelReadSpy.mockRestore()
    }
  })

  it('取り込みがロックを待っている間に同じ販促が作られても作成・更新件数がずれない', async () => {
    const input = {
      hotelId: HOTEL,
      rows: [{
        name: 'ロック待ちに作られる販促',
        channel: 'じゃらん',
        externalCode: 'RACE-C1',
        startDate: '2031-01-01',
        endDate: '2031-01-31',
        participation: 'JOINED' as const,
      }],
      accounts: [],
    }
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ota-promotion-import'), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await acquired

    const importing = importOtaPromotions(input)
    for (let i = 0; i < 100; i++) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('ota-promotion-import')
          AND objid = hashtext(${HOTEL})
          AND NOT granted
      `
      if (waiting.length > 0) break
      if (i === 99) throw new Error('販促取り込みがロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await prisma.campaign.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: 'ロック待ちに作られる販促',
        channel: 'じゃらん',
        externalCode: 'RACE-C1',
        startDate: new Date('2031-01-01T00:00:00Z'),
        endDate: new Date('2031-01-31T00:00:00Z'),
        participation: 'JOINED',
        source: 'ota',
      },
    })
    releaseLock()
    const result = await importing
    await lockTx

    expect(result).toMatchObject({ total: 1, created: 0, updated: 1 })
  })

  it('アカウント保存がロックを待っている間に同じチャネルが作られても更新として返す', async () => {
    const channel = 'ロック待ちOTA'
    await prisma.otaAccount.deleteMany({ where: { hotelId: HOTEL, channel } })
    const { lockTx, releaseLock } = await holdOtaAccountWriteLock()
    try {
      const saving = request(app)
        .put('/api/v1/settings/ota-accounts')
        .set(auth('manager'))
        .send({ hotelId: HOTEL, channel, facilityId: 'NEW-1' })
        .then((res) => res)
      await waitForOtaAccountWriteWaiter()
      const existing = await prisma.otaAccount.create({
        data: { tenantId: TENANT, hotelId: HOTEL, channel, facilityId: 'OLD-1' },
      })
      releaseLock()

      const res = await saving
      await lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const log = await prisma.auditLog.findFirstOrThrow({
        where: { tenantId: TENANT, entity: 'OtaAccount', entityId: existing.id },
        orderBy: { createdAt: 'desc' },
      })
      expect(log.action).toBe('UPDATE')
      expect(log.oldValue).toMatchObject({ facilityId: 'OLD-1' })
    } finally {
      releaseLock()
      await prisma.otaAccount.deleteMany({ where: { hotelId: HOTEL, channel } })
    }
  })

  it('取得結果の保存もアカウント書き込みのロックを待つ', async () => {
    const channel = '取込ロック待ちOTA'
    await prisma.otaAccount.deleteMany({ where: { hotelId: HOTEL, channel } })
    const key = (await request(app).post('/api/v1/settings/integration-keys').set(auth('admin')).send({ hotelId: HOTEL, name: '取得PCロック確認' })).body.data.key as string
    const { lockTx, releaseLock } = await holdOtaAccountWriteLock()
    try {
      const importing = request(app)
        .post('/api/v1/integrations/imports/ota-promotions')
        .set('Authorization', `Bearer ${key}`)
        .send({ rows: [], accounts: [{ channel, status: 'OK' }] })
        .then((res) => res)
      await waitForOtaAccountWriteWaiter()
      releaseLock()

      const res = await importing
      await lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await prisma.otaAccount.findFirst({ where: { hotelId: HOTEL, channel } })).toMatchObject({ lastStatus: 'OK' })
    } finally {
      releaseLock()
      await prisma.otaAccount.deleteMany({ where: { hotelId: HOTEL, channel } })
    }
  })

  it('販促の更新・削除はロック取得後の値を監査ログの更新前に使う', async () => {
    const created = await prisma.campaign.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '監査の直列化を確かめる販促',
        channel: '楽天トラベル',
        startDate: new Date('2031-02-01T00:00:00Z'),
        endDate: new Date('2031-02-10T00:00:00Z'),
        participation: 'UNDECIDED',
        source: 'manual',
      },
    })
    const body = {
      hotelId: HOTEL,
      name: created.name,
      channel: created.channel,
      startDate: '2031-02-01',
      endDate: '2031-02-10',
      participation: 'DECLINED',
    }

    const updateLock = await holdOtaPromotionWriteLock()
    try {
      const updating = request(app).put(`/api/v1/settings/ota-promotions/${created.id}`).set(auth('manager')).send(body).then((res) => res)
      await waitForOtaPromotionWriteWaiter()
      await prisma.campaign.update({ where: { id: created.id }, data: { participation: 'JOINED' } })
      updateLock.releaseLock()
      const res = await updating
      await updateLock.lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const log = await prisma.auditLog.findFirstOrThrow({
        where: { tenantId: TENANT, action: 'UPDATE', entity: 'Campaign', entityId: created.id },
        orderBy: { createdAt: 'desc' },
      })
      expect(log.oldValue).toMatchObject({ participation: 'JOINED' })
    } finally {
      updateLock.releaseLock()
    }

    const deleteLock = await holdOtaPromotionWriteLock()
    try {
      const deleting = request(app).delete(`/api/v1/settings/ota-promotions/${created.id}`).query({ hotelId: HOTEL }).set(auth('manager')).then((res) => res)
      await waitForOtaPromotionWriteWaiter()
      await prisma.campaign.update({ where: { id: created.id }, data: { participation: 'UNDECIDED' } })
      deleteLock.releaseLock()
      const res = await deleting
      await deleteLock.lockTx
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const log = await prisma.auditLog.findFirstOrThrow({
        where: { tenantId: TENANT, action: 'DELETE', entity: 'Campaign', entityId: created.id },
        orderBy: { createdAt: 'desc' },
      })
      expect(log.oldValue).toMatchObject({ participation: 'UNDECIDED' })
    } finally {
      deleteLock.releaseLock()
    }
  })

  it('他のテナントの販促・アカウントは見えない', async () => {
    const list = await request(app).get('/api/v1/settings/ota-promotions').query({ hotelId: HOTEL }).set(auth('other'))
    expect(list.status).toBe(403)
    const accounts = await request(app).get('/api/v1/settings/ota-accounts').query({ hotelId: HOTEL }).set(auth('other'))
    expect(accounts.status).toBe(403)
    const mine = await prisma.campaign.findFirst({ where: { hotelId: HOTEL } })
    const del = await request(app).delete(`/api/v1/settings/ota-promotions/${mine!.id}`).query({ hotelId: OTHER_HOTEL }).set(auth('other'))
    expect(del.status).toBe(404)
  })
})
