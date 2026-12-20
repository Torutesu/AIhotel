import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { createHash } from 'node:crypto'

// チャネル別の日次実績の取り込み（R-4-4）の統合テスト。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス octest）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'octest'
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
const KEY = `rsk_${'a'.repeat(43)}`

const dateOnly = (iso: string) => new Date(`${iso}T00:00:00Z`)

describeIntegration('チャネル別の日次実績の取り込み（R-4-4）', () => {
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
    request(app).post('/api/v1/imports/ota-channel-data').set('Authorization', `Bearer ${token}`).send(body)

  const rowsInDb = () => prisma.otaChannelData.findMany({ where: { hotelId: HOTEL_A }, orderBy: [{ date: 'asc' }, { channel: 'asc' }] })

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
    await prisma.salesChannel.createMany({
      data: [
        { tenantId: TENANT_A, hotelId: HOTEL_A, code: 'RAKUTEN', name: '楽天トラベル', category: 'OTA', commissionRate: 0.1 },
        { tenantId: TENANT_A, hotelId: HOTEL_A, code: 'JALAN', name: 'じゃらん', category: 'OTA', commissionRate: 0.1 },
      ],
    })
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
    const body = { hotelId: HOTEL_A, rows: [{ date: '2026-08-01', channel: 'RAKUTEN', roomsSold: 10, revenue: 100_000 }] }
    expect((await post(tokens.operator, body)).status).toBe(403)
    expect((await post(tokens.otherManager, body)).status).toBe(403)
  })

  it('dryRun は件数だけ返して書き込まない', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      dryRun: true,
      rows: [{ date: '2026-08-01', channel: 'RAKUTEN', roomsSold: 40, revenue: 800_000 }],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data).toMatchObject({ dryRun: true, total: 1, created: 1, updated: 0 })
    expect(await rowsInDb()).toHaveLength(0)
  })

  it('dryRun の綴り違いや行の知らない項目を黙って無視しない', async () => {
    const outer = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-10', channel: 'RAKUTEN', roomsSold: 1, revenue: 20_000 }],
      dryrun: true,
    })
    expect(outer.status, JSON.stringify(outer.body)).toBe(400)

    const row = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-10', channel: 'RAKUTEN', roomsSold: 1, revenue: 20_000, roomSold: 1 }],
    })
    expect(row.status, JSON.stringify(row.body)).toBe(400)
    expect(await prisma.otaChannelData.count({ where: { hotelId: HOTEL_A, date: dateOnly('2026-08-10') } })).toBe(0)
  })

  it('コード・表示名をコードへ正規化して保存し、ADR を算出する', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-01', channel: 'RAKUTEN', roomsSold: 40, revenue: 800_000, campaignFlag: true },
        { date: '2026-08-01', channel: 'じゃらん', roomsSold: 30, revenue: 600_000 },
      ],
    })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data).toMatchObject({ total: 2, created: 2, updated: 0 })

    const saved = await rowsInDb()
    expect(saved).toHaveLength(2)
    expect(saved.find((r) => r.channel === 'RAKUTEN')).toMatchObject({ roomsSold: 40, revenue: 800_000, adr: 20_000, campaignFlag: true })
    expect(saved.find((r) => r.channel === 'JALAN')).toMatchObject({ roomsSold: 30, revenue: 600_000, adr: 20_000, campaignFlag: false })

    const audit = await prisma.auditLog.findFirst({ where: { tenantId: TENANT_A, entity: 'OtaChannelData' } })
    expect(audit?.newValue).toMatchObject({ import: 'ota-channel-data', total: 2 })
  })

  it('販促だけの修正は既存の実績を残し、片方だけの実績修正は組として更新する', async () => {
    const campaignOnly = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-01', channel: 'RAKUTEN', campaignFlag: false }],
    })
    expect(campaignOnly.status, JSON.stringify(campaignOnly.body)).toBe(200)
    let saved = await prisma.otaChannelData.findFirstOrThrow({ where: { hotelId: HOTEL_A, channel: 'RAKUTEN' } })
    expect(saved).toMatchObject({ roomsSold: 40, revenue: 800_000, adr: 20_000, campaignFlag: false })

    const roomsOnly = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-01', channel: 'RAKUTEN', roomsSold: 50 }],
    })
    expect(roomsOnly.status, JSON.stringify(roomsOnly.body)).toBe(200)
    saved = await prisma.otaChannelData.findFirstOrThrow({ where: { hotelId: HOTEL_A, channel: 'RAKUTEN' } })
    expect(saved).toMatchObject({ roomsSold: 50, revenue: 800_000, adr: 16_000 })
  })

  it('未来の日付は実績として取り込まない', async () => {
    const before = await rowsInDb()
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2099-01-01', channel: 'RAKUTEN', roomsSold: 10, revenue: 100_000 }],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'rows.0.date' })]))
    expect(await rowsInDb()).toEqual(before)
  })

  it('未登録のチャネル・重複・実績の無い新規行・矛盾は1行も書き込まない', async () => {
    const before = await rowsInDb()
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-02', channel: 'UNKNOWN', roomsSold: 10, revenue: 100_000 },
        { date: '2026-08-02', channel: 'RAKUTEN', roomsSold: 10, revenue: 100_000 },
        { date: '2026-08-02', channel: '楽天トラベル', roomsSold: 10, revenue: 100_000 },
        { date: '2026-08-03', channel: 'JALAN', campaignFlag: true },
        { date: '2026-08-04', channel: 'JALAN', roomsSold: 0, revenue: 1_000 },
      ],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ field: 'rows.0.channel' }),
        expect.objectContaining({ field: 'rows.2.channel' }),
        expect.objectContaining({ field: 'rows.3.roomsSold' }),
        expect.objectContaining({ field: 'rows.4.revenue' }),
      ])
    )
    expect(await rowsInDb()).toEqual(before)
  })

  it('日付ごとの販売室数の合計が客室数を超えるファイルは止まる', async () => {
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-05', channel: 'RAKUTEN', roomsSold: 80, revenue: 800_000 },
        { date: '2026-08-05', channel: 'JALAN', roomsSold: 30, revenue: 300_000 },
      ],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'rows.0.roomsSold', message: '日付 2026-08-05 の販売室数の合計 110 がホテルの客室数 100 を超えています' },
      ])
    )
    expect(await prisma.otaChannelData.count({ where: { hotelId: HOTEL_A, date: dateOnly('2026-08-05') } })).toBe(0)
  })

  it('販売停止や親実績の販売可能室数を超えるチャネル別実績は止まる', async () => {
    await prisma.roomClosure.create({
      data: {
        tenantId: TENANT_A,
        hotelId: HOTEL_A,
        startDate: dateOnly('2026-08-12'),
        endDate: dateOnly('2026-08-12'),
        rooms: 10,
      },
    })
    const closureRes = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [
        { date: '2026-08-12', channel: 'RAKUTEN', roomsSold: 80, revenue: 800_000 },
        { date: '2026-08-12', channel: 'JALAN', roomsSold: 15, revenue: 150_000 },
      ],
    })
    expect(closureRes.status, JSON.stringify(closureRes.body)).toBe(400)
    expect(closureRes.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'rows.0.roomsSold', message: '日付 2026-08-12 の販売室数の合計 95 が販売可能室数 90 を超えています' },
      ])
    )

    await prisma.dailyData.create({
      data: { tenantId: TENANT_A, hotelId: HOTEL_A, date: dateOnly('2026-08-13'), availableRooms: 40 },
    })
    const parentRes = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-13', channel: 'RAKUTEN', roomsSold: 50, revenue: 500_000 }],
    })
    expect(parentRes.status, JSON.stringify(parentRes.body)).toBe(400)
    expect(parentRes.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'rows.0.roomsSold', message: '日付 2026-08-13 の販売室数の合計 50 が販売可能室数 40 を超えています' },
      ])
    )
    expect(await prisma.otaChannelData.count({ where: { hotelId: HOTEL_A, date: { in: [dateOnly('2026-08-12'), dateOnly('2026-08-13')] } } })).toBe(0)
  })

  it('保存済みのほかのチャネルを含めた合計が客室数を超える修正は止まる', async () => {
    // この時点で 2026-08-01 は RAKUTEN 50・JALAN 30（合計80）。JALAN を 60 にすると取り込み後の合計は110
    const res = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-01', channel: 'JALAN', roomsSold: 60 }],
    })
    expect(res.status).toBe(400)
    expect(res.body.errors).toEqual(
      expect.arrayContaining([
        { field: 'rows.0.roomsSold', message: '日付 2026-08-01 の販売室数の合計 110 がホテルの客室数 100 を超えています' },
      ])
    )
    const saved = await prisma.otaChannelData.findFirstOrThrow({ where: { hotelId: HOTEL_A, date: dateOnly('2026-08-01'), channel: 'JALAN' } })
    expect(saved.roomsSold).toBe(30)
  })

  it('同時取り込みでも日付の販売室数の合計が客室数を超えない', async () => {
    const date = dateOnly('2026-08-08')
    const lockedRow = await prisma.otaChannelData.create({
      data: { tenantId: TENANT_A, hotelId: HOTEL_A, date, channel: 'RAKUTEN', roomsSold: 1, revenue: 20_000, adr: 20_000 },
    })

    // 1件目の更新が既存行のロックで待っている間に2件目を検証させる。
    // 検証と書き込みが分かれていると、両方が「合計81」を見て通り、最後は160になる
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      const locked = await tx.$executeRaw`
        UPDATE "OtaChannelData" SET "roomsSold" = "roomsSold"
        WHERE "id" = ${lockedRow.id}
      `
      if (locked !== 1) throw new Error(`行ロックの対象が ${locked} 件でした`)
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])

    try {
      const first = post(tokens.manager, {
        hotelId: HOTEL_A,
        rows: [{ date: '2026-08-08', channel: 'RAKUTEN', roomsSold: 80, revenue: 1_600_000 }],
      }).then((res) => res)
      // 1件目が既存行のロックを待ち始めてから2件目を読ませる。寝かすだけだと、
      // 検証前に解放されて直列に成功し、この競合を再現できない
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ count: number }>>`
          SELECT COUNT(*)::int AS count FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND state = 'active' AND query LIKE '%OtaChannelData%'
        `
        if ((waiting[0]?.count ?? 0) > 0) break
        if (attempt === 99) throw new Error('1件目の取り込みが行ロックを待ちませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
      const second = post(tokens.manager, {
        hotelId: HOTEL_A,
        rows: [{ date: '2026-08-08', channel: 'JALAN', roomsSold: 80, revenue: 1_600_000 }],
      }).then((res) => res)
      await new Promise((resolve) => setTimeout(resolve, 200))
      releaseLock()

      const [firstRes, secondRes] = await Promise.all([first, second])
      await lockTx
      expect([firstRes.status, secondRes.status].sort()).toEqual([200, 400])
      const saved = await prisma.otaChannelData.findMany({ where: { hotelId: HOTEL_A, date } })
      expect(saved.reduce((sum, row) => sum + (row.roomsSold ?? 0), 0)).toBeLessThanOrEqual(100)
    } finally {
      releaseLock()
    }
  })

  it('同じ表示名のチャネルは名前では取り込まず、一意なコードでは取り込める', async () => {
    await prisma.salesChannel.createMany({
      data: [
        { tenantId: TENANT_A, hotelId: HOTEL_A, code: 'AGT_A', name: '代理店', category: 'リアルAGT' },
        { tenantId: TENANT_A, hotelId: HOTEL_A, code: 'AGT_B', name: '代理店', category: 'リアルAGT' },
      ],
    })

    const byName = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-07', channel: '代理店', roomsSold: 10, revenue: 100_000 }],
    })
    expect(byName.status).toBe(400)
    expect(byName.body.errors).toEqual(expect.arrayContaining([expect.objectContaining({ field: 'rows.0.channel' })]))
    expect(await prisma.otaChannelData.count({ where: { hotelId: HOTEL_A, date: dateOnly('2026-08-07') } })).toBe(0)

    const byCode = await post(tokens.manager, {
      hotelId: HOTEL_A,
      rows: [{ date: '2026-08-07', channel: 'agt_a', roomsSold: 10, revenue: 100_000 }],
    })
    expect(byCode.status, JSON.stringify(byCode.body)).toBe(200)
    expect(await prisma.otaChannelData.findFirstOrThrow({ where: { hotelId: HOTEL_A, date: dateOnly('2026-08-07') } })).toMatchObject({ channel: 'AGT_A' })

    await prisma.salesChannel.deleteMany({ where: { hotelId: HOTEL_A, code: { in: ['AGT_A', 'AGT_B'] } } })
  })

  it('連携キーの受け口でも同じ契約で取り込み、受信記録と監査ログに残る', async () => {
    const res = await request(app)
      .post('/api/v1/integrations/imports/ota-channel-data')
      .set('Authorization', `Bearer ${KEY}`)
      .send({ rows: [{ date: '2026-08-06', channel: 'RAKUTEN', roomsSold: 10, revenue: 100_000 }] })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    const saved = await prisma.otaChannelData.findFirstOrThrow({ where: { hotelId: HOTEL_A, date: dateOnly('2026-08-06') } })
    expect(saved).toMatchObject({ tenantId: TENANT_A, channel: 'RAKUTEN', roomsSold: 10 })

    const run = await prisma.integrationRun.findFirst({ where: { hotelId: HOTEL_A, kind: 'ota-channel-data' }, orderBy: { createdAt: 'desc' } })
    expect(run).toMatchObject({ status: 'SUCCEEDED', rowCount: 1 })
    const audit = await prisma.auditLog.findFirst({ where: { tenantId: TENANT_A, entity: 'OtaChannelData', entityId: HOTEL_A }, orderBy: { createdAt: 'desc' } })
    expect(audit?.newValue).toMatchObject({ import: 'ota-channel-data', via: 'integration-key' })
  })
  it('既存実績の表示名とコードを二重に保存せず、使用中の識別子変更を止める', async () => {
    const { updateSalesChannelService } = await import('../services/salesChannelService.js')
    const date = '2026-07-15'
    const hotelId = HOTEL_A
    const existing = await prisma.otaChannelData.create({ data: { hotelId, tenantId: TENANT_A, channel: '楽天トラベル', date: new Date(date), roomsSold: 3 } })
    try {
      for (const dryRun of [true, false]) {
        const res = await post(tokens.manager, {hotelId, dryRun, rows: [{date, channel: 'RAKUTEN', roomsSold: 4}]})
        expect(res.status).toBe(400)
      }
      expect(await prisma.otaChannelData.count({where: {hotelId, date: new Date(date)}})).toBe(1)
      const channel = await prisma.salesChannel.findFirstOrThrow({where: {hotelId, code: 'RAKUTEN'}})
      await expect(updateSalesChannelService(channel.id, { hotelId, code: 'NEW', name: channel.name })).rejects.toThrow(/使用中/)
    } finally {
      await prisma.otaChannelData.delete({where: {id: existing.id}})
    }
  })

})
