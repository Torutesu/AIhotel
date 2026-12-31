import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import ExcelJS from 'exceljs'
import { crc32, deflateRawSync } from 'node:zlib'
import { Open } from 'unzipper'
import { addUtcDays, todayJst } from '../lib/date.js'

// 初期設定（#13）の統合テスト: ホテルタイプ・マーケットの保存と、初期設定の進み具合。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス sutest）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'sutest'
const TENANT = `${PREFIX}-tenant`
const OTHER_TENANT = `${PREFIX}-tenant-b`
const HOTEL = `${PREFIX}-hotel`
const NEW_HOTEL = `${PREFIX}-hotel-new`
const RACE_HOTEL = `${PREFIX}-hotel-race`
const PASSWORD = 'Test1234'

function writeZip(entries: Array<{ path: string; data: Buffer }>): Buffer {
  const chunks: Buffer[] = []
  const central: Buffer[] = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.path, 'utf8')
    const compressed = deflateRawSync(entry.data)
    const crc = crc32(entry.data) >>> 0

    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(8, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(compressed.length, 18)
    local.writeUInt32LE(entry.data.length, 22)
    local.writeUInt16LE(name.length, 26)
    local.writeUInt16LE(0, 28)

    const header = Buffer.alloc(46)
    header.writeUInt32LE(0x02014b50, 0)
    header.writeUInt16LE(20, 4)
    header.writeUInt16LE(20, 6)
    header.writeUInt16LE(0, 8)
    header.writeUInt16LE(8, 10)
    header.writeUInt16LE(0, 12)
    header.writeUInt16LE(0, 14)
    header.writeUInt32LE(crc, 16)
    header.writeUInt32LE(compressed.length, 20)
    header.writeUInt32LE(entry.data.length, 24)
    header.writeUInt16LE(name.length, 28)
    header.writeUInt16LE(0, 30)
    header.writeUInt16LE(0, 32)
    header.writeUInt16LE(0, 34)
    header.writeUInt16LE(0, 36)
    header.writeUInt32LE(0, 38)
    header.writeUInt32LE(offset, 42)

    chunks.push(local, name, compressed)
    central.push(header, name)
    offset += local.length + name.length + compressed.length
  }
  const centralOffset = offset
  const centralSize = central.reduce((sum, chunk) => sum + chunk.length, 0)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(centralSize, 12)
  end.writeUInt32LE(centralOffset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...chunks, ...central, end])
}

async function replaceZipEntry(zip: Buffer, path: string, data: Buffer): Promise<Buffer> {
  const directory = await Open.buffer(zip)
  const entries: Array<{ path: string; data: Buffer }> = []
  for (const file of directory.files.filter((entry) => entry.type === 'File')) {
    entries.push({ path: file.path, data: file.path === path ? data : await file.buffer() })
  }
  return writeZip(entries)
}

describeIntegration('初期設定（#13）', () => {
  let app: Express
  let prisma: PrismaClient
  const tokens: Record<string, string> = {}
  const today = todayJst()

  const auth = (key: string) => ({ Authorization: `Bearer ${tokens[key]}` })
  const status = async (key = 'admin') => {
    const res = await request(app).get(`/api/v1/hotels/${HOTEL}/setup-status`).set(auth(key))
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return res.body.data as { ready: boolean; items: Array<{ key: string; done: boolean; required: boolean; detail: string | null }> }
  }
  const item = (s: Awaited<ReturnType<typeof status>>, key: string) => s.items.find((i) => i.key === key)!

  async function holdHotelRowLock(hotelId: string, deactivate = false) {
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      const locked = deactivate
        ? await tx.$executeRaw`UPDATE "Hotel" SET "isActive" = false WHERE "id" = ${hotelId}`
        : await tx.$executeRaw`UPDATE "Hotel" SET "name" = "name" WHERE "id" = ${hotelId}`
      if (locked !== 1) throw new Error(`行ロックの対象が ${locked} 件でした`)
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])
    return { lockTx, releaseLock }
  }

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: { in: [TENANT, OTHER_TENANT] } }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { in: [TENANT, OTHER_TENANT] } } })
  }

  beforeAll(async () => {
    const appModule = await import('../app.js')
    app = appModule.app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()

    const password = await bcrypt.hash(PASSWORD, 10)
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: TENANT } })
    await prisma.tenant.create({ data: { id: OTHER_TENANT, code: OTHER_TENANT, name: OTHER_TENANT } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: '初期設定ホテル', totalRooms: 10 } })
    await prisma.hotel.create({ data: { id: NEW_HOTEL, tenantId: TENANT, name: '系列の新ホテル', totalRooms: 10 } })
    await prisma.hotel.create({ data: { id: RACE_HOTEL, tenantId: TENANT, name: '複製競合の確認ホテル', totalRooms: 10 } })
    await prisma.user.createMany({
      data: [
        { email: `${PREFIX}-admin@example.com`, password, name: 'a', role: 'ADMIN', tenantId: TENANT },
        { email: `${PREFIX}-other@example.com`, password, name: 'b', role: 'ADMIN', tenantId: OTHER_TENANT },
      ],
    })
    for (const key of ['admin', 'other']) {
      const res = await request(app).post('/api/v1/auth/login').send({ email: `${PREFIX}-${key}@example.com`, password: PASSWORD })
      tokens[key] = res.body.data.tokens.accessToken
    }
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('作成直後は必須項目が未完了で ready=false。予算は任意項目', async () => {
    const s = await status()
    expect(s.ready).toBe(false)
    expect(item(s, 'basic')).toMatchObject({ done: false, detail: 'ホテルタイプ・都道府県が未設定です' })
    expect(item(s, 'roomTypes').detail).toBe('部屋タイプが登録されていません')
    expect(item(s, 'budget').required).toBe(false)
  })

  it('他テナントの管理者は 403', async () => {
    const res = await request(app).get(`/api/v1/hotels/${HOTEL}/setup-status`).set(auth('other'))
    expect(res.status).toBe(403)
  })

  it('ホテルタイプとマーケットを保存できる。市区町村コードが都道府県と食い違えば 400', async () => {
    const bad = await request(app)
      .put(`/api/v1/settings/hotel/${HOTEL}`)
      .set(auth('admin'))
      .send({ prefectureCode: '13', municipalityCode: '271004' })
    expect(bad.status).toBe(400)

    const badCheckDigit = await request(app)
      .put(`/api/v1/settings/hotel/${HOTEL}`)
      .set(auth('admin'))
      .send({ prefectureCode: '13', municipalityCode: '131010' })
    expect(badCheckDigit.status).toBe(400)
    expect(JSON.stringify(badCheckDigit.body.errors)).toContain('検査数字')

    const res = await request(app)
      .put(`/api/v1/settings/hotel/${HOTEL}`)
      .set(auth('admin'))
      .send({ hotelType: 'RYOKAN', prefectureCode: '13', municipalityCode: '131016', marketArea: '丸の内' })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    expect(res.body.data).toMatchObject({ hotelType: 'RYOKAN', prefectureCode: '13', marketArea: '丸の内' })
    expect(item(await status(), 'basic').done).toBe(true)

    // 片方だけの更新でも、保存後の組み合わせが食い違うなら弾く
    const badMunicipalityOnly = await request(app)
      .put(`/api/v1/settings/hotel/${HOTEL}`)
      .set(auth('admin'))
      .send({ municipalityCode: '271004' })
    expect(badMunicipalityOnly.status).toBe(400)
    const badPrefectureOnly = await request(app)
      .put(`/api/v1/settings/hotel/${HOTEL}`)
      .set(auth('admin'))
      .send({ prefectureCode: '27' })
    expect(badPrefectureOnly.status).toBe(400)
    const badHotelUpdate = await request(app)
      .put(`/api/v1/hotels/${HOTEL}`)
      .set(auth('admin'))
      .send({ municipalityCode: '271004' })
    expect(badHotelUpdate.status).toBe(400)
    expect(await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL } })).toMatchObject({
      prefectureCode: '13',
      municipalityCode: '131016',
    })
  })

  it('地域コードの同時片方更新では不整合を残さない', async () => {
    await prisma.hotel.update({ where: { id: HOTEL }, data: { prefectureCode: null, municipalityCode: null } })
    const { lockTx, releaseLock } = await holdHotelRowLock(HOTEL)

    try {
      const settingsUpdate = request(app)
        .put(`/api/v1/settings/hotel/${HOTEL}`)
        .set(auth('admin'))
        .send({ prefectureCode: '13' })
        .then((res) => res)
      await new Promise((resolve) => setTimeout(resolve, 200))
      const hotelUpdate = request(app)
        .put(`/api/v1/hotels/${HOTEL}`)
        .set(auth('admin'))
        .send({ municipalityCode: '271004' })
        .then((res) => res)
      await new Promise((resolve) => setTimeout(resolve, 200))
      releaseLock()

      const [settingsRes, hotelRes] = await Promise.all([settingsUpdate, hotelUpdate])
      await lockTx
      expect([settingsRes.status, hotelRes.status].sort()).toEqual([200, 400])
      const after = await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL } })
      if (after.prefectureCode && after.municipalityCode) {
        expect(after.municipalityCode.startsWith(after.prefectureCode)).toBe(true)
      }
    } finally {
      releaseLock()
      await prisma.hotel.update({ where: { id: HOTEL }, data: { prefectureCode: '13', municipalityCode: '131016' } })
    }
  })

  it('必須項目を揃えると ready=true になる', async () => {
    // 部屋タイプ: 合計が総客室数と一致しないと未完了
    await prisma.roomType.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: 'S', code: 'S', capacity: 1, count: 6 } })
    expect(item(await status(), 'roomTypes').detail).toContain('合計 6 が総客室数 10 と一致しません')
    await prisma.roomType.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: 'T', code: 'T', capacity: 2, count: 4 } })

    await prisma.priceRank.createMany({
      data: [1, 2, 3, 4, 5].map((rank) => ({ tenantId: TENANT, hotelId: HOTEL, rank, label: `R${rank}`, price1P: rank * 5000, price2P: rank * 9000 })),
    })
    await prisma.competitor.createMany({
      data: [1, 2, 3].map((n) => ({ tenantId: TENANT, hotelId: HOTEL, name: `競合${n}` })),
    })
    await prisma.dailyData.createMany({
      data: Array.from({ length: 300 }, (_, i) => ({
        tenantId: TENANT,
        hotelId: HOTEL,
        date: addUtcDays(today, -(i + 1)),
        soldRooms: 5,
        totalRevenue: 50_000,
      })),
    })
    await prisma.user.create({
      data: { email: `${PREFIX}-op@example.com`, password: 'x', name: 'o', role: 'OPERATOR', tenantId: TENANT, hotelId: HOTEL },
    })

    const s = await status()
    expect(s.items.filter((i) => i.required && !i.done)).toEqual([])
    expect(s.ready).toBe(true)
    // 予算は任意なので、未登録でも ready に影響しない
    expect(item(s, 'budget').done).toBe(false)
  })

  it('室料不明でも販売室数のある実績日を過去実績に数える', async () => {
    // 開業10日前のホテルは 8 日分（開業からの日数の8割）の実績で足りる
    const hotelId = `${PREFIX}-rooms-only-hotel`
    await prisma.hotel.create({
      data: { id: hotelId, tenantId: TENANT, name: '室料不明ホテル', totalRooms: 10, openedOn: addUtcDays(today, -10) },
    })
    try {
      await prisma.dailyData.createMany({
        data: Array.from({ length: 8 }, (_, i) => ({
          tenantId: TENANT,
          hotelId,
          date: addUtcDays(today, -(i + 1)),
          soldRooms: 5,
          totalRevenue: null,
        })),
      })
      const res = await request(app).get(`/api/v1/hotels/${hotelId}/setup-status`).set(auth('admin'))
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const actuals = (res.body.data.items as Array<{ key: string; done: boolean }>).find((i) => i.key === 'actuals')
      expect(actuals?.done).toBe(true)
    } finally {
      await prisma.hotel.deleteMany({ where: { id: hotelId } })
    }
  })

  it('ホテルの同時更新では、監査ログへ渡す更新前が実際の直前の値になる', async () => {
    const hotelId = `${PREFIX}-hotel-update-race`
    await prisma.hotel.create({ data: { id: hotelId, tenantId: TENANT, name: '更新前のホテル', totalRooms: 10 } })
    const { lockTx, releaseLock } = await holdHotelRowLock(hotelId)

    try {
      const first = request(app).put(`/api/v1/hotels/${hotelId}`).set(auth('admin')).send({ name: 'ホテル更新A' }).then((res) => res)
      const second = request(app).put(`/api/v1/hotels/${hotelId}`).set(auth('admin')).send({ name: 'ホテル更新B' }).then((res) => res)
      await new Promise((resolve) => setTimeout(resolve, 300))
      releaseLock()
      const results = await Promise.all([first, second])
      await lockTx

      expect(results.map((res) => res.status)).toEqual([200, 200])
      const audits = await prisma.auditLog.findMany({
        where: { entity: 'Hotel', entityId: hotelId, action: 'UPDATE' },
      })
      expect(audits).toHaveLength(2)
      const beforeNames = audits.map((log) => (log.oldValue as { name?: string } | null)?.name)
      expect(beforeNames.filter((name) => name === '更新前のホテル')).toHaveLength(1)
      expect(beforeNames.filter((name) => name === 'ホテル更新A' || name === 'ホテル更新B')).toHaveLength(1)
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
    }
  })

  it('ホテル削除と更新が重なっても、削除済みホテルを更新しない', async () => {
    const hotelId = `${PREFIX}-hotel-delete-race`
    await prisma.hotel.create({ data: { id: hotelId, tenantId: TENANT, name: '削除するホテル', totalRooms: 10 } })
    const { lockTx, releaseLock } = await holdHotelRowLock(hotelId, true)

    try {
      const updating = request(app).put(`/api/v1/hotels/${hotelId}`).set(auth('admin')).send({ name: '削除後の更新' }).then((res) => res)
      await new Promise((resolve) => setTimeout(resolve, 300))
      releaseLock()
      const res = await updating
      await lockTx

      expect(res.status, JSON.stringify(res.body)).toBe(404)
      const stored = await prisma.hotel.findUniqueOrThrow({ where: { id: hotelId } })
      expect(stored).toMatchObject({ isActive: false, name: '削除するホテル' })
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
    }
  })

  describe('連携先の記録（#13）', () => {
    const integrationLockKey = (kind: string) => `${HOTEL}:${kind}`

    async function holdIntegrationLock(kind: string) {
      let releaseLock!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
      const release = new Promise<void>((resolve) => { releaseLock = resolve })
      const key = integrationLockKey(kind)
      const lockTx = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('hotel-integration-write'), hashtext(${key}))`
        lockAcquired()
        await release
      })
      await Promise.race([acquired, lockTx])
      return { lockTx, releaseLock }
    }

    async function waitForIntegrationWaiter(kind: string) {
      const key = integrationLockKey(kind)
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
          SELECT granted
          FROM pg_locks
          WHERE locktype = 'advisory'
            AND classid = hashtext('hotel-integration-write')
            AND objid = hashtext(${key})
            AND NOT granted
        `
        if (waiting.length > 0) return
        if (attempt === 99) throw new Error('連携先の書き込みがロック待ちになりませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }

    it('種別ごとに1件で、保存し直すと更新になる。削除できる。他テナントは 403', async () => {
      const put = (body: object, key = 'admin') =>
        request(app).put('/api/v1/settings/integrations').set(auth(key)).send({ hotelId: HOTEL, ...body })
      expect((await put({ kind: 'PMS', product: 'NEHOPS', status: 'PLANNED' })).status).toBe(200)
      const updated = await put({ kind: 'PMS', product: 'NEHOPS', connectionMethod: 'Windows端末からCSV', status: 'TESTING' })
      expect(updated.body.data).toMatchObject({ status: 'TESTING', connectionMethod: 'Windows端末からCSV' })
      await put({ kind: 'SITE_CONTROLLER', product: 'TLリンカーン', status: 'PLANNED' })

      const list = await request(app).get('/api/v1/settings/integrations').query({ hotelId: HOTEL }).set(auth('admin'))
      expect(list.body.data.map((i: { kind: string }) => i.kind)).toEqual(['PMS', 'SITE_CONTROLLER'])

      expect((await put({ kind: 'PMS', product: 'x', status: 'PLANNED' }, 'other')).status).toBe(403)
      const del = await request(app).delete('/api/v1/settings/integrations/SITE_CONTROLLER').query({ hotelId: HOTEL }).set(auth('admin'))
      expect(del.status).toBe(200)
    })

    it('保存がロックを待っている間に同じ種別が作られても、監査ログを更新として残す', async () => {
      await prisma.hotelIntegration.deleteMany({ where: { hotelId: HOTEL, kind: 'SITE_CONTROLLER' } })
      const { lockTx, releaseLock } = await holdIntegrationLock('SITE_CONTROLLER')
      try {
        const saving = request(app)
          .put('/api/v1/settings/integrations')
          .set(auth('admin'))
          .send({ hotelId: HOTEL, kind: 'SITE_CONTROLLER', product: '新しいSC', status: 'TESTING' })
          .then((res) => res)
        await waitForIntegrationWaiter('SITE_CONTROLLER')
        const existing = await prisma.hotelIntegration.create({
          data: { tenantId: TENANT, hotelId: HOTEL, kind: 'SITE_CONTROLLER', product: '既存のSC' },
        })
        releaseLock()

        const res = await saving
        await lockTx
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        const log = await prisma.auditLog.findFirstOrThrow({
          where: { tenantId: TENANT, entity: 'HotelIntegration', entityId: existing.id },
          orderBy: { createdAt: 'desc' },
        })
        expect(log.action).toBe('UPDATE')
        expect(log.oldValue).toMatchObject({ product: '既存のSC' })
      } finally {
        releaseLock()
        await prisma.hotelIntegration.deleteMany({ where: { hotelId: HOTEL, kind: 'SITE_CONTROLLER' } })
      }
    })

    it('削除も同じ連携先のロックを待つ', async () => {
      await prisma.hotelIntegration.deleteMany({ where: { hotelId: HOTEL, kind: 'SITE_CONTROLLER' } })
      await prisma.hotelIntegration.create({
        data: { tenantId: TENANT, hotelId: HOTEL, kind: 'SITE_CONTROLLER', product: '消すSC' },
      })
      const { lockTx, releaseLock } = await holdIntegrationLock('SITE_CONTROLLER')
      try {
        const deleting = request(app)
          .delete('/api/v1/settings/integrations/SITE_CONTROLLER')
          .query({ hotelId: HOTEL })
          .set(auth('admin'))
          .then((res) => res)
        await waitForIntegrationWaiter('SITE_CONTROLLER')
        releaseLock()

        const res = await deleting
        await lockTx
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(await prisma.hotelIntegration.count({ where: { hotelId: HOTEL, kind: 'SITE_CONTROLLER' } })).toBe(0)
      } finally {
        releaseLock()
        await prisma.hotelIntegration.deleteMany({ where: { hotelId: HOTEL, kind: 'SITE_CONTROLLER' } })
      }
    })
  })

  describe('設定の複製（#13）', () => {
    it('既存ホテルから部屋タイプ・料金ランク・価格戦略を複製でき、2回目は既にあるので 400', async () => {
      await prisma.pricingStrategyConfig.create({
        data: { tenantId: TENANT, hotelId: HOTEL, weightOccupancy: 50, weightAdr: 50, weightCompetitor: 0, minRank: 2 },
      })
      const body = { hotelId: NEW_HOTEL, sourceHotelId: HOTEL, items: ['roomTypes', 'priceRanks', 'strategy'] }
      const res = await request(app).post('/api/v1/settings/copy-from').set(auth('admin')).send(body)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data.copied).toEqual({ roomTypes: 2, priceRanks: 5, strategy: 1 })
      expect(await prisma.pricingStrategyConfig.findUnique({ where: { hotelId: NEW_HOTEL } })).toMatchObject({ weightAdr: 50, minRank: 2 })

      const again = await request(app).post('/api/v1/settings/copy-from').set(auth('admin')).send(body)
      expect(again.status).toBe(400)
      expect(again.body.error).toContain('部屋タイプ・料金ランク・価格戦略')
    })

    it('複製の確認中に価格戦略が登録されても汎用の409ではなく400にする', async () => {
      const servicePrisma = (await import('../lib/prisma.js')).prisma
      const transaction = servicePrisma.$transaction
      let entered!: () => void
      let release!: () => void
      const checking = new Promise<void>((resolve) => {
        entered = resolve
      })
      const gate = new Promise<void>((resolve) => {
        release = resolve
      })
      const transactionSpy = vi.spyOn(servicePrisma, '$transaction')
      transactionSpy.mockImplementationOnce((async (callback: unknown, options?: unknown) => {
        entered()
        await gate
        return transaction.call(servicePrisma, callback as never, options as never)
      }) as never)

      try {
        const copying = request(app)
          .post('/api/v1/settings/copy-from')
          .set(auth('admin'))
          .send({ hotelId: RACE_HOTEL, sourceHotelId: HOTEL, items: ['strategy'] })
          .then((response) => response)
        await checking
        // 複製元と複製先を読んだあと、複製用のトランザクションへ入る前に画面から登録された場合を再現する
        await prisma.pricingStrategyConfig.create({
          data: { tenantId: TENANT, hotelId: RACE_HOTEL, weightOccupancy: 100, weightAdr: 0, weightCompetitor: 0 },
        })
        release()
        const res = await copying
        expect(res.status, JSON.stringify(res.body)).toBe(400)
        expect(res.body.error).toContain('複製先に既に設定がある')
      } finally {
        release()
        transactionSpy.mockRestore()
      }
    })

    it('論理削除済みの部屋タイプ・料金ランクを物理削除せず履歴への参照を残す', async () => {
      const hotelId = `${PREFIX}-hotel-copy-inactive`
      await prisma.hotel.create({ data: { id: hotelId, tenantId: TENANT, name: '複製先の旧ホテル', totalRooms: 10 } })
      const inactiveRoom = await prisma.roomType.create({
        data: { tenantId: TENANT, hotelId, name: '旧シングル', code: 'S', capacity: 1, count: 5, isActive: false },
      })
      const unrelatedRoom = await prisma.roomType.create({
        data: { tenantId: TENANT, hotelId, name: '旧和室', code: 'W', capacity: 4, count: 1, isActive: false },
      })
      const inactiveRank = await prisma.priceRank.create({
        data: { tenantId: TENANT, hotelId, rank: 1, label: '旧R1', price1P: 1000, price2P: 2000, isActive: false },
      })
      const daily = await prisma.dailyData.create({
        data: { tenantId: TENANT, hotelId, date: addUtcDays(today, -1), soldRooms: 1, totalRevenue: 1000 },
      })
      const roomDaily = await prisma.dailyRoomData.create({
        data: { tenantId: TENANT, dailyDataId: daily.id, roomTypeId: inactiveRoom.id, soldRooms: 1, revenue: 1000 },
      })

      const res = await request(app)
        .post('/api/v1/settings/copy-from')
        .set(auth('admin'))
        .send({ hotelId, sourceHotelId: HOTEL, items: ['roomTypes', 'priceRanks'] })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await prisma.roomType.findUnique({ where: { id: inactiveRoom.id } })).toMatchObject({ code: 'S', isActive: true })
      expect(await prisma.roomType.findUnique({ where: { id: unrelatedRoom.id } })).toMatchObject({ code: 'W', isActive: false })
      expect(await prisma.priceRank.findUnique({ where: { id: inactiveRank.id } })).toMatchObject({ rank: 1, isActive: true })
      expect(await prisma.dailyRoomData.findUnique({ where: { id: roomDaily.id } })).toMatchObject({ roomTypeId: inactiveRoom.id })
    })

    it('他テナントのホテルからは複製できない', async () => {
      const res = await request(app)
        .post('/api/v1/settings/copy-from')
        .set(auth('other'))
        .send({ hotelId: NEW_HOTEL, sourceHotelId: HOTEL, items: ['roomTypes'] })
      expect(res.status).toBe(403)
    })
  })

  describe('初期設定シート（Excel — #13）', () => {
    async function download(hotelId: string) {
      const res = await request(app)
        .get(`/api/v1/hotels/${hotelId}/setup-workbook`)
        .set(auth('admin'))
        .buffer(true)
        .parse((r, done) => {
          const chunks: Buffer[] = []
          r.on('data', (c: Buffer) => chunks.push(c))
          r.on('end', () => done(null, Buffer.concat(chunks)))
        })
      expect(res.status).toBe(200)
      const wb = new ExcelJS.Workbook()
      await wb.xlsx.load(res.body as unknown as ArrayBuffer)
      return wb
    }
    const upload = async (hotelId: string, wb: ExcelJS.Workbook, dryRun = false, partial = false) =>
      request(app)
        .post(`/api/v1/hotels/${hotelId}/setup-workbook`)
        .set(auth('admin'))
        .send({ dryRun, partial, fileBase64: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') })

    async function holdHotelLock(hotelId: string) {
      let releaseLock!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
      const release = new Promise<void>((resolve) => { releaseLock = resolve })
      const lockTx = prisma.$transaction(async (tx) => {
        const locked = await tx.$executeRaw`UPDATE "Hotel" SET "name" = "name" WHERE "id" = ${hotelId}`
        if (locked !== 1) throw new Error(`行ロックの対象が ${locked} 件でした`)
        lockAcquired()
        await release
      })
      await Promise.race([acquired, lockTx])
      return { lockTx, releaseLock }
    }

    async function waitForHotelLockWaiter() {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ count: number }>>`
          SELECT COUNT(*)::int AS count FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND state = 'active' AND query LIKE '%Hotel%'
        `
        if ((waiting[0]?.count ?? 0) > 0) return
        if (attempt === 99) throw new Error('取り込みがホテル行のロックを待ちませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }

    async function holdAdvisoryLock(key: string, hotelId: string) {
      let releaseLock!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
      const release = new Promise<void>((resolve) => { releaseLock = resolve })
      const lockTx = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}), hashtext(${hotelId}))`
        lockAcquired()
        await release
      })
      await Promise.race([acquired, lockTx])
      return { lockTx, releaseLock }
    }

    async function waitForAdvisoryLockWaiter() {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const waiting = await prisma.$queryRaw<Array<{ count: number }>>`
          SELECT COUNT(*)::int AS count FROM pg_stat_activity
          WHERE wait_event_type = 'Lock' AND state = 'active' AND query LIKE '%pg_advisory_xact_lock%'
        `
        if ((waiting[0]?.count ?? 0) > 0) return
        if (attempt === 99) throw new Error('取り込みが advisory lock を待ちませんでした')
        await new Promise((resolve) => setTimeout(resolve, 20))
      }
    }

    it('現在の設定が埋まったシートを出力し、書き換えて取り込むと差分が反映される', async () => {
      const wb = await download(HOTEL)
      expect(wb.getWorksheet('部屋タイプ')!.rowCount).toBe(3) // 見出し + 2件
      expect(wb.getWorksheet('基本情報')!.getRow(4).getCell(2).value).toBe('旅館')

      wb.getWorksheet('基本情報')!.getRow(4).getCell(2).value = 'リゾートホテル'
      wb.getWorksheet('料金ランク')!.addRow([6, 'R6', 30000, 54000])
      wb.getWorksheet('予算')!.addRow([2030, 1, 1_000_000, 300, 20000, 85.5])

      const dry = await upload(HOTEL, wb, true)
      expect(dry.status, JSON.stringify(dry.body)).toBe(200)
      expect(dry.body.data).toMatchObject({ dryRun: true, priceRanks: { created: 1, updated: 5 }, budgets: { created: 1, updated: 0 } })
      expect((await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL } })).hotelType).toBe('RYOKAN')

      const res = await upload(HOTEL, wb)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect((await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL } })).hotelType).toBe('RESORT')
      expect(await prisma.priceRank.count({ where: { hotelId: HOTEL, isActive: true } })).toBe(6)
      const budget = await prisma.monthlyBudget.findFirstOrThrow({ where: { hotelId: HOTEL, year: 2030, month: 1 } })
      expect(budget.budgetOccupancy).toBeCloseTo(0.855)
    })

    it('dryRun の綴り違いを黙って捨てず、実書き込みせず 400 にする', async () => {
      const wb = await download(NEW_HOTEL)
      wb.getWorksheet('料金ランク')!.addRow([88, 'R88', 30000, 54000])
      const res = await request(app)
        .post(`/api/v1/hotels/${NEW_HOTEL}/setup-workbook`)
        .set(auth('admin'))
        .send({ dryrun: true, fileBase64: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') })
      expect(res.status).toBe(400)
      expect(await prisma.priceRank.count({ where: { hotelId: NEW_HOTEL, rank: 88 } })).toBe(0)
    })

    it('停止済みの部屋タイプ・料金ランクを通常取込で復活させない', async () => {
      const hotelId = `${PREFIX}-hotel-inactive-import`
      await prisma.hotel.create({ data: { id: hotelId, tenantId: TENANT, name: '停止行の取込確認', totalRooms: 10 } })
      await prisma.roomType.create({
        data: { tenantId: TENANT, hotelId, name: '旧シングル', code: 'S', capacity: 1, count: 5, isActive: false },
      })
      await prisma.priceRank.create({
        data: { tenantId: TENANT, hotelId, rank: 1, label: '旧R1', price1P: 1000, price2P: 2000, isActive: false },
      })
      const wb = new ExcelJS.Workbook()
      wb.addWorksheet('説明').getCell('B1').value = JSON.stringify([TENANT, hotelId])
      const roomTypes = wb.addWorksheet('部屋タイプ')
      roomTypes.addRow(['コード', '名称', '定員', '室数'])
      roomTypes.addRow(['S', '新シングル', 1, 6])
      const priceRanks = wb.addWorksheet('料金ランク')
      priceRanks.addRow(['ランク', 'ラベル', '1名料金', '2名料金'])
      priceRanks.addRow([1, 'R1', 3000, 5000])
      const { importSetupWorkbookService } = await import('../services/setupWorkbookService.js')

      await expect(
        importSetupWorkbookService({ hotelId, fileBase64: Buffer.from(await wb.xlsx.writeBuffer()).toString('base64') })
      ).rejects.toMatchObject({ statusCode: 400 })
      expect(await prisma.roomType.findFirstOrThrow({ where: { hotelId, code: 'S' } })).toMatchObject({ name: '旧シングル', count: 5, isActive: false })
      expect(await prisma.priceRank.findFirstOrThrow({ where: { hotelId, rank: 1 } })).toMatchObject({ label: '旧R1', price1P: 1000, isActive: false })
    })

    it('販売チャネル・価格戦略・売上の定義などの施設ごとの定義もシートで入れられる（はいむるぶし導入計画）', async () => {
      const wb = await download(HOTEL)
      const basic = wb.getWorksheet('基本情報')!
      const rowOf = (key: string) => {
        let found = 0
        basic.eachRow((row, n) => {
          if (row.getCell(1).value === key) found = n
        })
        return basic.getRow(found)
      }
      expect(rowOf('年度の起算月').getCell(2).value).toBe(4)
      rowOf('年度の起算月').getCell(2).value = 10
      rowOf('売上の定義').getCell(2).value = '純部屋代（税抜き）'
      rowOf('COMPを販売に数える').getCell(2).value = 'しない'
      wb.getWorksheet('販売チャネル')!.addRow(['楽天トラベル', '楽天', 'OTA', 10])
      const st = wb.getWorksheet('価格戦略')!
      const setStrategy = (label: string, value: string | number) =>
        st.eachRow((row) => {
          if (row.getCell(1).value === label) row.getCell(2).value = value
        })
      setStrategy('稼働率重視（%）', 50)
      setStrategy('ADR重視（%）', 30)
      setStrategy('競合追従度（%）', 20)
      setStrategy('推奨ランクの上限', 4)

      const res = await upload(HOTEL, wb)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data).toMatchObject({ salesChannels: { created: 1, updated: 0 }, strategyUpdated: true })
      const hotel = await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL } })
      expect(hotel).toMatchObject({ fiscalYearStartMonth: 10, revenueBasis: 'ROOM_NET', compCountsAsSold: false })
      const channel = await prisma.salesChannel.findFirstOrThrow({ where: { hotelId: HOTEL, code: '楽天トラベル' } })
      expect(channel).toMatchObject({ name: '楽天', category: 'OTA' })
      expect(channel.commissionRate).toBeCloseTo(0.1)
      const strategy = await prisma.pricingStrategyConfig.findUniqueOrThrow({ where: { hotelId: HOTEL } })
      expect(strategy).toMatchObject({ weightOccupancy: 50, weightAdr: 30, weightCompetitor: 20, maxRank: 4 })

      // 書き出すと今の値が入っていて、そのまま取り込み直せる（チャネルは大文字・小文字を区別しない）
      const again = await download(HOTEL)
      again.getWorksheet('販売チャネル')!.getRow(2).getCell(1).value = '楽天トラベル'
      const second = await upload(HOTEL, again, true)
      expect(second.status, JSON.stringify(second.body)).toBe(200)
      expect(second.body.data).toMatchObject({ salesChannels: { created: 0, updated: 1 }, strategyUpdated: false })

      // 価格戦略の変更は、画面の保存と同じく変えた項目の前後が監査ログに残る
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { entity: 'PricingStrategyConfig', entityId: HOTEL },
        orderBy: { createdAt: 'desc' },
      })
      // 今と同じ値の項目は書かないので、前後に出るのは変わった項目だけ
      expect(audit.oldValue).toMatchObject({ maxRank: null })
      expect(audit.newValue).toMatchObject({ weightAdr: 30, weightCompetitor: 20, maxRank: 4 })

      // 書き出した後に画面で変えた項目は、古いシートを取り込み直しても戻らない
      await prisma.pricingStrategyConfig.update({ where: { hotelId: HOTEL }, data: { priceElasticity: 1.5 } })
      const third = await upload(HOTEL, again)
      expect(third.status, JSON.stringify(third.body)).toBe(200)
      expect(third.body.data.strategyUpdated).toBe(false)
      expect((await prisma.pricingStrategyConfig.findUniqueOrThrow({ where: { hotelId: HOTEL } })).priceElasticity).toBe(1.5)

      // 重みの合計が100%でなければ 400（画面の保存と同じ検証）
      setStrategy('競合追従度（%）', 10)
      const bad = await upload(HOTEL, wb)
      expect(bad.status).toBe(400)
      expect(JSON.stringify(bad.body.errors)).toContain('価格戦略')
    })

    it('価格戦略の同時取り込みで推奨ランクの下限・上限を逆転させない', async () => {
      const hotelId = `${PREFIX}-hotel-strategy-race`
      await prisma.hotel.create({ data: { id: hotelId, tenantId: TENANT, name: '価格戦略レース', totalRooms: 10 } })
      await prisma.pricingStrategyConfig.create({ data: { tenantId: TENANT, hotelId, minRank: 1, maxRank: 10 } })
      const { importSetupWorkbookService } = await import('../services/setupWorkbookService.js')

      const workbook = async (label: '推奨ランクの下限' | '推奨ランクの上限', value: number, fiscalMonth: number) => {
        const wb = new ExcelJS.Workbook()
        wb.addWorksheet('説明').getCell('B1').value = JSON.stringify([TENANT, hotelId])
        const basic = wb.addWorksheet('基本情報')
        basic.addRow(['項目', '値'])
        basic.addRow(['年度の起算月', fiscalMonth])
        const strategy = wb.addWorksheet('価格戦略')
        strategy.addRow(['項目', '値', '書き出したときの値'])
        strategy.addRow([label, value, null])
        return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64')
      }
      const lower = await workbook('推奨ランクの下限', 8, 3)
      const upper = await workbook('推奨ランクの上限', 5, 11)

      // 2件とも同じ下限1・上限10を読んで検証したあと、ホテル行の書き込みで待たせる。
      // ロックを外すと、片方が書き終わってからもう片方が進む
      let releaseLock!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
      const release = new Promise<void>((resolve) => { releaseLock = resolve })
      const lockTx = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "Hotel" SET "updatedAt" = "updatedAt" WHERE "id" = ${hotelId}`
        lockAcquired()
        await release
      })
      await acquired

      try {
        const first = importSetupWorkbookService({ hotelId, fileBase64: lower })
        const second = importSetupWorkbookService({ hotelId, fileBase64: upper })
        await new Promise((resolve) => setTimeout(resolve, 200))
        releaseLock()
        const results = await Promise.allSettled([first, second])
        await lockTx

        const fulfilled = results.filter((r) => r.status === 'fulfilled')
        const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
        expect(fulfilled).toHaveLength(1)
        expect(rejected).toHaveLength(1)
        expect((rejected[0].reason as { statusCode?: number }).statusCode).toBe(409)
        const stored = await prisma.pricingStrategyConfig.findUniqueOrThrow({ where: { hotelId } })
        expect(stored.minRank).not.toBeNull()
        expect(stored.maxRank).not.toBeNull()
        expect(stored.minRank!).toBeLessThanOrEqual(stored.maxRank!)
      } finally {
        releaseLock()
        await lockTx.catch(() => undefined)
      }
    })

    it('価格戦略の同時取り込みでは監査ログの更新前をロック取得後の値にする', async () => {
      const hotelId = `${PREFIX}-hotel-strategy-audit-race`
      await prisma.hotel.create({ data: { id: hotelId, tenantId: TENANT, name: '価格戦略監査レース', totalRooms: 10 } })
      await prisma.pricingStrategyConfig.create({ data: { tenantId: TENANT, hotelId, minRank: 1, maxRank: 10 } })
      const { importSetupWorkbookService } = await import('../services/setupWorkbookService.js')

      const workbook = async (value: number) => {
        const wb = new ExcelJS.Workbook()
        wb.addWorksheet('説明').getCell('B1').value = JSON.stringify([TENANT, hotelId])
        const strategy = wb.addWorksheet('価格戦略')
        strategy.addRow(['項目', '値', '書き出したときの値'])
        strategy.addRow(['推奨ランクの上限', value, null])
        return Buffer.from(await wb.xlsx.writeBuffer()).toString('base64')
      }
      const firstFile = await workbook(8)
      const secondFile = await workbook(9)

      // 先に行ロックを取り、2件とも初期値を読んでから書き込みを待つ順序を作る
      let releaseLock!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
      const release = new Promise<void>((resolve) => { releaseLock = resolve })
      const lockTx = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "PricingStrategyConfig" SET "updatedAt" = "updatedAt" WHERE "hotelId" = ${hotelId}`
        lockAcquired()
        await release
      })
      await acquired

      try {
        const first = importSetupWorkbookService({ hotelId, fileBase64: firstFile })
        const second = importSetupWorkbookService({ hotelId, fileBase64: secondFile })
        await new Promise((resolve) => setTimeout(resolve, 200))
        releaseLock()
        const [firstResult, secondResult] = await Promise.all([first, second])
        await lockTx

        const befores = [firstResult.strategyChange?.before.maxRank, secondResult.strategyChange?.before.maxRank]
        expect(befores.filter((value) => value === 10)).toHaveLength(1)
        expect(befores.filter((value) => value === 8 || value === 9)).toHaveLength(1)
      } finally {
        releaseLock()
        await lockTx.catch(() => undefined)
      }
    })

    it('基本情報の片方の行を省いたシートでも、地域コードの食い違いは 400', async () => {
      await prisma.hotel.update({ where: { id: HOTEL }, data: { prefectureCode: '13', municipalityCode: '131016' } })
      const wb = await download(HOTEL)
      const basic = wb.getWorksheet('基本情報')!
      let prefectureRow = 0
      basic.eachRow((row, n) => {
        if (row.getCell(1).value === '都道府県コード') prefectureRow = n
      })
      basic.spliceRows(prefectureRow, 1)
      basic.eachRow((row) => {
        if (row.getCell(1).value === '市区町村コード') row.getCell(2).value = '271004'
      })

      const res = await upload(HOTEL, wb, true)
      expect(res.status, JSON.stringify(res.body)).toBe(400)
      expect(JSON.stringify(res.body.errors)).toContain('市区町村コードの先頭2桁が都道府県コードと一致しません')
      expect(await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL } })).toMatchObject({ prefectureCode: '13', municipalityCode: '131016' })
    })

    it('市区町村コードの検査数字が違う行は 400 で、何も書き込まない', async () => {
      const wb = await download(HOTEL)
      wb.getWorksheet('基本情報')!.eachRow((row) => {
        if (row.getCell(1).value === '市区町村コード') row.getCell(2).value = '131010'
      })
      const before = await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL } })
      const res = await upload(HOTEL, wb)
      expect(res.status).toBe(400)
      expect(JSON.stringify(res.body.errors)).toContain('検査数字')
      expect(await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL } })).toMatchObject({
        prefectureCode: before.prefectureCode,
        municipalityCode: before.municipalityCode,
      })
    })

    it('基本情報のシート取り込みと画面更新が同時でも地域コードの不整合を残さない', async () => {
      await prisma.hotel.update({ where: { id: HOTEL }, data: { prefectureCode: null, municipalityCode: null } })
      const wb = await download(HOTEL)
      const basic = wb.getWorksheet('基本情報')!
      let prefectureRow = 0
      basic.eachRow((row, n) => {
        if (row.getCell(1).value === '都道府県コード') prefectureRow = n
        if (row.getCell(1).value === '市区町村コード') row.getCell(2).value = '131016'
      })
      basic.spliceRows(prefectureRow, 1)

      const { lockTx, releaseLock } = await holdHotelLock(HOTEL)
      try {
        const imported = upload(HOTEL, wb).then((res) => res)
        await new Promise((resolve) => setTimeout(resolve, 200))
        const updated = request(app)
          .put(`/api/v1/settings/hotel/${HOTEL}`)
          .set(auth('admin'))
          .send({ prefectureCode: '27' })
          .then((res) => res)
        await new Promise((resolve) => setTimeout(resolve, 200))
        releaseLock()

        const [importRes, updateRes] = await Promise.all([imported, updated])
        await lockTx
        const statuses = [importRes.status, updateRes.status]
        expect(statuses.filter((status) => status === 200)).toHaveLength(1)
        expect(statuses.filter((status) => status === 400 || status === 409)).toHaveLength(1)
        const after = await prisma.hotel.findUniqueOrThrow({ where: { id: HOTEL } })
        if (after.prefectureCode && after.municipalityCode) {
          expect(after.municipalityCode.startsWith(after.prefectureCode)).toBe(true)
        }
      } finally {
        releaseLock()
        await prisma.hotel.update({ where: { id: HOTEL }, data: { prefectureCode: '13', municipalityCode: '131016' } })
      }
    })

    it('シートで実績に使われた経路名を上書きせず、大小違いの既存コードを保持する', async () => {
      const scope = { tenantId: TENANT, hotelId: NEW_HOTEL }
      const row = await prisma.salesChannel.create({ data: { ...scope, code: 'PMS_01', name: '旧経路' } })
      const actual = await prisma.otaChannelData.create({ data: { ...scope, date: new Date('2030-02-01'), channel: '旧経路', roomsSold: 1 } })
      try {
        const wb = await download(NEW_HOTEL)
        const sheet = wb.getWorksheet('販売チャネル')!
        const entry = sheet.getRows(2, sheet.rowCount - 1)!.find(r => r.getCell(1).value === row.code)!
        entry.getCell(1).value = 'pms_01'
        entry.getCell(2).value = '新経路'
        for (const dryRun of [true, false]) {
          const res = await upload(NEW_HOTEL, wb, dryRun, true)
          expect(res.status).toBe(400)
          expect(JSON.stringify(res.body)).toContain('使用中のチャネル')
        }
        entry.getCell(2).value = '旧経路'
        entry.getCell(3).value = '直販'
        expect((await upload(NEW_HOTEL, wb, false, true)).status).toBe(200)
        expect(await prisma.salesChannel.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({ code: 'PMS_01', name: '旧経路', category: '直販' })
      } finally {
        await prisma.otaChannelData.delete({ where: { id: actual.id } })
        await prisma.salesChannel.delete({ where: { id: row.id } })
      }
    })

    it('初期設定シートと手動登録が同時でも競合5社を超えない', async () => {
      await prisma.competitor.deleteMany({ where: { hotelId: NEW_HOTEL } })
      const wb = await download(NEW_HOTEL)
      for (const n of [1, 2, 3, 4, 5]) wb.getWorksheet('競合')!.addRow([`シート競合${n}`, '', ''])

      const { lockTx, releaseLock } = await holdHotelLock(NEW_HOTEL)
      try {
        const imported = upload(NEW_HOTEL, wb).then((res) => res)
        await waitForHotelLockWaiter()
        const manual = request(app)
          .post('/api/v1/settings/competitors')
          .set(auth('admin'))
          .send({ hotelId: NEW_HOTEL, name: '手動競合' })
          .then((res) => res)
        await new Promise((resolve) => setTimeout(resolve, 200))
        releaseLock()

        const [importRes, manualRes] = await Promise.all([imported, manual])
        await lockTx
        expect([importRes.status, manualRes.status].sort()).toEqual([200, 400])
        expect(await prisma.competitor.count({ where: { hotelId: NEW_HOTEL, isActive: true } })).toBeLessThanOrEqual(5)
      } finally {
        releaseLock()
      }
    })

    it('同じ名前の競合があるときは初期設定シートを取り込まない', async () => {
      await prisma.competitor.deleteMany({ where: { hotelId: NEW_HOTEL } })
      const wb = await download(NEW_HOTEL)
      for (const n of [1, 2, 3]) wb.getWorksheet('競合')!.addRow([`シート競合${n}`, '', ''])
      await prisma.competitor.createMany({
        data: [
          { tenantId: TENANT, hotelId: NEW_HOTEL, name: '重複競合' },
          { tenantId: TENANT, hotelId: NEW_HOTEL, name: '重複競合' },
          { tenantId: TENANT, hotelId: NEW_HOTEL, name: '既存競合' },
        ],
      })
      try {
        const res = await upload(NEW_HOTEL, wb)
        expect(res.status, JSON.stringify(res.body)).toBe(400)
        expect(JSON.stringify(res.body.errors)).toContain('同じ名前')
        // 名前の重複を1件に数えて上限を通り、6件目を作らないこと
        expect(await prisma.competitor.count({ where: { hotelId: NEW_HOTEL, isActive: true } })).toBe(3)
      } finally {
        await prisma.competitor.deleteMany({ where: { hotelId: NEW_HOTEL } })
      }
    })

    it('削除済みと同じ名前の競合があっても有効な行を更新する', async () => {
      await prisma.competitor.deleteMany({ where: { hotelId: NEW_HOTEL } })
      const active = await prisma.competitor.create({
        data: { tenantId: TENANT, hotelId: NEW_HOTEL, name: '再利用競合', category: '有効' },
      })
      const inactive = await prisma.competitor.create({
        data: { tenantId: TENANT, hotelId: NEW_HOTEL, name: '再利用競合', category: '削除済み', isActive: false },
      })
      try {
        const wb = await download(NEW_HOTEL)
        wb.getWorksheet('競合')!.getRow(2).getCell(2).value = 'シート区分'
        const res = await upload(NEW_HOTEL, wb)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect((await prisma.competitor.findUniqueOrThrow({ where: { id: active.id } })).category).toBe('シート区分')
        expect(await prisma.competitor.findUniqueOrThrow({ where: { id: inactive.id } })).toMatchObject({
          category: '削除済み',
          isActive: false,
        })
        expect(await prisma.competitor.count({ where: { hotelId: NEW_HOTEL, name: '再利用競合', isActive: true } })).toBe(1)
      } finally {
        await prisma.competitor.deleteMany({ where: { hotelId: NEW_HOTEL } })
      }
    })

    it('初期設定シートと手動登録が同時でも同じ販売チャネルを二重に作らない', async () => {
      await prisma.competitor.deleteMany({ where: { hotelId: NEW_HOTEL } })
      await prisma.salesChannel.deleteMany({ where: { hotelId: NEW_HOTEL, code: 'RACE_CH' } })
      const wb = await download(NEW_HOTEL)
      wb.getWorksheet('販売チャネル')!.addRow(['RACE_CH', 'シートのチャネル', 'OTA', 10])

      const { lockTx, releaseLock } = await holdHotelLock(NEW_HOTEL)
      try {
        const imported = upload(NEW_HOTEL, wb).then((res) => res)
        await waitForHotelLockWaiter()
        const manual = request(app)
          .post('/api/v1/settings/sales-channels')
          .set(auth('admin'))
          .send({ hotelId: NEW_HOTEL, code: 'RACE_CH', name: '手動のチャネル' })
          .then((res) => res)
        await new Promise((resolve) => setTimeout(resolve, 200))
        releaseLock()

        const [importRes, manualRes] = await Promise.all([imported, manual])
        await lockTx
        expect([importRes.status, manualRes.status].sort()).toEqual([200, 400])
        expect(await prisma.salesChannel.count({ where: { hotelId: NEW_HOTEL, code: 'RACE_CH' } })).toBe(1)
      } finally {
        releaseLock()
      }
    })

    it('取り込み中に登録された同じ販売チャネルをシートで上書きしない', async () => {
      await prisma.competitor.deleteMany({ where: { hotelId: NEW_HOTEL } })
      await prisma.salesChannel.deleteMany({ where: { hotelId: NEW_HOTEL, code: 'RACE_CH' } })
      const wb = await download(NEW_HOTEL)
      wb.getWorksheet('販売チャネル')!.addRow(['RACE_CH', 'シートのチャネル', 'OTA', 10])

      const { lockTx, releaseLock } = await holdAdvisoryLock('sales-channel-write', NEW_HOTEL)
      try {
        const imported = upload(NEW_HOTEL, wb).then((res) => res)
        await waitForAdvisoryLockWaiter()
        // 取り込み前の確認のあとに行ができる状態を再現し、読み直しで検出できることを確かめる
        await prisma.salesChannel.create({
          data: { tenantId: TENANT, hotelId: NEW_HOTEL, code: 'RACE_CH', name: '手動のチャネル', category: '直販', commissionRate: null },
        })
        releaseLock()

        const importRes = await imported
        await lockTx
        expect(importRes.status).toBe(409)
        const saved = await prisma.salesChannel.findFirstOrThrow({ where: { hotelId: NEW_HOTEL, code: 'RACE_CH' } })
        expect(saved).toMatchObject({ name: '手動のチャネル', category: '直販' })
      } finally {
        releaseLock()
      }
    })

    it('初期設定シートと手動登録が同時でも同じ部屋タイプを二重に作らない', async () => {
      await prisma.roomType.deleteMany({ where: { hotelId: NEW_HOTEL, code: 'RACE_RT' } })
      const wb = await download(NEW_HOTEL)
      wb.getWorksheet('部屋タイプ')!.addRow(['RACE_RT', 'シートの部屋タイプ', 2, 4])

      const { lockTx, releaseLock } = await holdHotelLock(NEW_HOTEL)
      try {
        const imported = upload(NEW_HOTEL, wb).then((res) => res)
        await waitForHotelLockWaiter()
        const manual = request(app)
          .post('/api/v1/settings/room-types')
          .set(auth('admin'))
          .send({ hotelId: NEW_HOTEL, code: 'RACE_RT', name: '手動の部屋タイプ', capacity: 1, count: 2 })
          .then((res) => res)
        await new Promise((resolve) => setTimeout(resolve, 200))
        releaseLock()

        const [importRes, manualRes] = await Promise.all([imported, manual])
        await lockTx
        expect([importRes.status, manualRes.status].sort()).toEqual([200, 409])
        expect(await prisma.roomType.count({ where: { hotelId: NEW_HOTEL, code: 'RACE_RT' } })).toBe(1)
        const saved = await prisma.roomType.findFirstOrThrow({ where: { hotelId: NEW_HOTEL, code: 'RACE_RT' } })
        expect(saved).toMatchObject({ name: 'シートの部屋タイプ', capacity: 2, count: 4 })
      } finally {
        releaseLock()
        await prisma.roomType.deleteMany({ where: { hotelId: NEW_HOTEL, code: 'RACE_RT' } })
      }
    })

    it('初期設定シートと手動登録が同時でも同じ料金ランクを二重に作らない', async () => {
      await prisma.priceRank.deleteMany({ where: { hotelId: NEW_HOTEL, rank: 99 } })
      const wb = await download(NEW_HOTEL)
      wb.getWorksheet('料金ランク')!.addRow([99, 'シート', 30_000, 50_000])

      const { lockTx, releaseLock } = await holdHotelLock(NEW_HOTEL)
      try {
        const imported = upload(NEW_HOTEL, wb).then((res) => res)
        await waitForHotelLockWaiter()
        const manual = request(app)
          .post('/api/v1/settings/price-ranks')
          .set(auth('admin'))
          .send({ hotelId: NEW_HOTEL, rank: 99, label: '手動', price1P: 20_000, price2P: 40_000 })
          .then((res) => res)
        await new Promise((resolve) => setTimeout(resolve, 200))
        releaseLock()

        const [importRes, manualRes] = await Promise.all([imported, manual])
        await lockTx
        expect([importRes.status, manualRes.status].sort()).toEqual([200, 409])
        expect(await prisma.priceRank.count({ where: { hotelId: NEW_HOTEL, rank: 99 } })).toBe(1)
        const saved = await prisma.priceRank.findFirstOrThrow({ where: { hotelId: NEW_HOTEL, rank: 99 } })
        expect(saved).toMatchObject({ label: 'シート', price1P: 30_000, price2P: 50_000 })
      } finally {
        releaseLock()
        await prisma.priceRank.deleteMany({ where: { hotelId: NEW_HOTEL, rank: 99 } })
      }
    })

    it('月次予算の手動登録は初期設定シートと同じ鍵を待つ', async () => {
      await prisma.monthlyBudget.deleteMany({ where: { hotelId: NEW_HOTEL, year: 2032 } })
      const { lockTx, releaseLock } = await holdAdvisoryLock('budget-write', NEW_HOTEL)
      try {
        let settled = false
        const saving = request(app)
          .put('/api/v1/settings/budgets')
          .set(auth('admin'))
          .send({ hotelId: NEW_HOTEL, year: 2032, months: [{ month: 1, budgetRevenue: 1_000_000 }] })
          .then((res) => {
            settled = true
            return res
          })
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(settled).toBe(false)
        releaseLock()

        const res = await saving
        await lockTx
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(await prisma.monthlyBudget.count({ where: { hotelId: NEW_HOTEL, year: 2032, month: 1 } })).toBe(1)
      } finally {
        releaseLock()
        await prisma.monthlyBudget.deleteMany({ where: { hotelId: NEW_HOTEL, year: 2032 } })
      }
    })

    it('初期設定シートの予算件数はロックの内側で再集計する', async () => {
      await prisma.monthlyBudget.deleteMany({ where: { hotelId: NEW_HOTEL, year: 2033 } })
      const wb = await download(NEW_HOTEL)
      wb.getWorksheet('予算')!.addRow([2033, 1, 2_000_000, 100, 20_000, 80])

      const { lockTx, releaseLock } = await holdAdvisoryLock('budget-write', NEW_HOTEL)
      try {
        const imported = upload(NEW_HOTEL, wb).then((res) => res)
        await waitForAdvisoryLockWaiter()
        await prisma.monthlyBudget.create({
          data: { tenantId: TENANT, hotelId: NEW_HOTEL, year: 2033, month: 1, budgetRevenue: 1_000_000 },
        })
        releaseLock()

        const res = await imported
        await lockTx
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        expect(res.body.data.budgets).toEqual({ created: 0, updated: 1 })
      } finally {
        releaseLock()
        await prisma.monthlyBudget.deleteMany({ where: { hotelId: NEW_HOTEL, year: 2033 } })
      }
    })

    it('不正な行があればシート名と行番号つきで 400 になり、何も書き込まない', async () => {
      await prisma.competitor.deleteMany({ where: { hotelId: NEW_HOTEL } })
      const wb = await download(NEW_HOTEL)
      wb.getWorksheet('部屋タイプ')!.addRow(['BAD CODE', '', 0, 1])
      wb.getWorksheet('競合')!.addRow(['競合X', '', '', 'not-a-url'])
      const before = await prisma.competitor.count({ where: { hotelId: NEW_HOTEL } })
      const res = await upload(NEW_HOTEL, wb)
      expect(res.status).toBe(400)
      const fields = res.body.errors.map((e: { field: string }) => e.field)
      expect(fields).toContain('部屋タイプ!4')
      expect(fields).toContain('競合!2')
      expect(await prisma.competitor.count({ where: { hotelId: NEW_HOTEL } })).toBe(before)
    })

    it('確定分のみは施設を照合し、空欄・未完成行・料金体系を保留して明示ゼロを反映する', async () => {
      const wb = await download(HOTEL)
      expect((await upload(NEW_HOTEL, wb, true, true)).status).toBe(400)
      wb.worksheets[0].getCell('B2').value = 'partial-only'
      expect((await upload(HOTEL, wb, true)).status).toBe(400)
      for (const addr of ['B2','B3','B4']) wb.getWorksheet('基本情報')!.getCell(addr).value = null
      wb.getWorksheet('部屋タイプ')!.addRow(['HOLD', '保留', 2])
      wb.getWorksheet('部屋タイプ')!.addRow(['READY', '確定', 2, 1])
      wb.getWorksheet('料金ランク')!.addRow([100, '保留'])
      const where = { hotelId: HOTEL, year: 2032, month: 1 }
      await prisma.monthlyBudget.create({ data: { tenantId: TENANT, ...where, budgetRooms: 99, budgetRevenue: 123 } })
      wb.getWorksheet('予算')!.addRow([2032, 1, 0])
      const comp = await prisma.competitor.create({ data: { tenantId: TENANT, hotelId: HOTEL, name: '部分競合', otaUrls: { other: 'https://example.org' } } })
      wb.getWorksheet('競合')!.addRow([comp.name])
      const dry = await upload(HOTEL, wb, true, true)
      expect(dry.status, JSON.stringify(dry.body)).toBe(200)
      expect(dry.body.data.deferred).toContain('料金ランク（全体）')
      expect((await prisma.monthlyBudget.findFirstOrThrow({ where })).budgetRevenue).toBe(123)
      const result = await upload(HOTEL, wb, false, true)
      expect(result.status, JSON.stringify(result.body)).toBe(200)
      expect(await prisma.monthlyBudget.findFirstOrThrow({ where })).toMatchObject({ budgetRooms: 99, budgetRevenue: 0 })
      expect((await prisma.competitor.findUniqueOrThrow({ where: { id: comp.id } })).otaUrls).toEqual(comp.otaUrls)
      expect(await prisma.roomType.findMany({ where: { hotelId: HOTEL, code: { in: ['READY','HOLD'] } }, select: { code: true } })).toEqual([{ code: 'READY' }])
      wb.getWorksheet('部屋タイプ')!.addRow(['BAD', '不正', 0, 1])
      expect((await upload(HOTEL, wb, false, true)).status).toBe(400)
    })

    it('開業日に存在しない日付があれば 400 にし、別日へ丸めて保存しない', async () => {
      const wb = await download(NEW_HOTEL)
      const basic = wb.getWorksheet('基本情報')!
      basic.eachRow((row) => {
        if (row.getCell(1).value === '開業日') row.getCell(2).value = '2026-02-30'
      })
      const res = await upload(NEW_HOTEL, wb)
      expect(res.status).toBe(400)
      expect(JSON.stringify(res.body.errors)).toContain('開業日')
      expect((await prisma.hotel.findUniqueOrThrow({ where: { id: NEW_HOTEL } })).openedOn).toBeNull()
    })

    it('Excel でないファイルは 400', async () => {
      const res = await request(app)
        .post(`/api/v1/hotels/${HOTEL}/setup-workbook`)
        .set(auth('admin'))
        .send({ fileBase64: Buffer.from('hello').toString('base64') })
      expect(res.status).toBe(400)
    })

    it.each([
      ['結合セル', 'sheet1', '</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:XFD1048576"/></mergeCells>'],
      ['入力規則', 'sheet1', '</sheetData>', '</sheetData><dataValidations count="1"><dataValidation type="whole" sqref="A1:XFD1048576"/></dataValidations>'],
      ['列幅', 'sheet1', '<sheetData>', '<cols><col min="1" max="999999999" width="9" customWidth="1"/></cols><sheetData>'],
      ['行番号', 'sheet1', '</sheetData>', '<row r="4000000000"><c r="A4000000000"><v>1</v></c></row></sheetData>'],
      ['名前付き範囲', 'workbook', '</sheets>', "</sheets><definedNames><definedName name=\"x\">'使い方'!$A$1:$XFD$1048576</definedName></definedNames>"],
    ])('全シートに及ぶ%sを書いた小さな Excel でもサーバーが止まらない', async (label, part, from, to) => {
      const original = Buffer.from(await (await download(HOTEL)).xlsx.writeBuffer())
      const path = part === 'workbook' ? 'xl/workbook.xml' : 'xl/worksheets/sheet1.xml'
      const file = (await Open.buffer(original)).files.find((f) => f.path === path)!
      // 書き出した側の範囲の要素は外してから、細工した要素だけを入れる
      const xml = (await file.buffer()).toString('utf8').replace(/<(cols|mergeCells|dataValidations)[ >].*?<\/\1>/gs, '')
      expect(xml).toContain(from)
      const res = await request(app)
        .post(`/api/v1/hotels/${HOTEL}/setup-workbook`)
        .set(auth('admin'))
        .send({ dryRun: true, fileBase64: (await replaceZipEntry(original, path, Buffer.from(xml.replace(from, to)))).toString('base64') })
      expect(res.status, JSON.stringify(res.body)).toBe(['行番号', '名前付き範囲'].includes(label) ? 400 : 200)
    }, 20_000)

    it('展開後が大きすぎる xlsx は Excel として読む前に 400', async () => {
      const wb = await download(HOTEL)
      const original = Buffer.from(await wb.xlsx.writeBuffer())
      const row = '<row r="1"/>'
      const rowCount = Math.ceil((5 * 1024 * 1024 + 1) / row.length)
      const sheet = Buffer.from(
        `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${row.repeat(rowCount)}</sheetData></worksheet>`
      )
      const inflated = await replaceZipEntry(original, 'xl/worksheets/sheet1.xml', sheet)
      expect(inflated.length).toBeLessThan(650_000)

      const res = await request(app)
        .post(`/api/v1/hotels/${HOTEL}/setup-workbook`)
        .set(auth('admin'))
        .send({ fileBase64: inflated.toString('base64') })
      expect(res.status).toBe(400)
      expect(res.body.error).toContain('展開後のサイズ')
    })
  })
})
