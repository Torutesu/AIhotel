import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'srace-tenant'
const HOTEL = 'srace-hotel'

describeIntegration('設定マスタの同時作成', () => {
  let prisma: PrismaClient
  let createPriceRankService: typeof import('../services/settingsService.js').createPriceRankService
  let deleteCompetitorService: typeof import('../services/settingsService.js').deleteCompetitorService
  let updatePriceRankService: typeof import('../services/settingsService.js').updatePriceRankService
  let deletePriceRankService: typeof import('../services/settingsService.js').deletePriceRankService
  let createRoomTypeService: typeof import('../services/settingsService.js').createRoomTypeService
  let updateRoomTypeService: typeof import('../services/settingsService.js').updateRoomTypeService
  let updateHotelSettingsService: typeof import('../services/settingsService.js').updateHotelSettingsService
  let createSalesChannelService: typeof import('../services/salesChannelService.js').createSalesChannelService
  let updateSalesChannelService: typeof import('../services/salesChannelService.js').updateSalesChannelService

  beforeAll(async () => {
    ;({ createPriceRankService, updatePriceRankService, deletePriceRankService, deleteCompetitorService, createRoomTypeService, updateRoomTypeService, updateHotelSettingsService } = await import('../services/settingsService.js'))
    ;({ createSalesChannelService, updateSalesChannelService } = await import('../services/salesChannelService.js'))
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '設定同時作成テナント' } })
    await prisma.hotel.create({
      data: { id: HOTEL, tenantId: TENANT, name: '設定同時作成ホテル', totalRooms: 100 },
    })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })


  async function holdRoomTypeLock(id: string) {
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      const locked = await tx.$executeRaw`UPDATE "RoomType" SET "name" = "name" WHERE "id" = ${id}`
      if (locked !== 1) throw new Error(`行ロックの対象が ${locked} 件でした`)
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])
    return { lockTx, releaseLock }
  }

  async function waitForRoomTypeLockWaiter() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const waiting = await prisma.$queryRaw<Array<{ count: number }>>`
        SELECT COUNT(*)::int AS count FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND state = 'active' AND query LIKE '%RoomType%'
      `
      if ((waiting[0]?.count ?? 0) > 0) return
      if (attempt === 99) throw new Error('部屋タイプ更新が行ロックを待ちませんでした')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  async function holdPriceRankWriteLock() {
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('price-rank-create'), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])
    return { lockTx, releaseLock }
  }

  async function waitForPriceRankWriteWaiter() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('price-rank-create')
          AND objid = hashtext(${HOTEL})
          AND NOT granted
      `
      if (waiting.length > 0) return
      if (attempt === 99) throw new Error('料金ランクの書き込みがロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  async function holdCompetitorWriteLock() {
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('competitor-create'), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await Promise.race([acquired, lockTx])
    return { lockTx, releaseLock }
  }

  async function waitForCompetitorWriteWaiter() {
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('competitor-create')
          AND objid = hashtext(${HOTEL})
          AND NOT granted
      `
      if (waiting.length > 0) return
      if (attempt === 99) throw new Error('競合ホテルの削除がロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
  }

  it('同じ料金ランクを同時に作っても1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        createPriceRankService({ hotelId: HOTEL, rank: 1, label: 'R01', price1P: 10000, price2P: 18000 })
      )
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(5)
    expect(rejected.every((r) => (r.reason as { statusCode?: number }).statusCode === 409)).toBe(true)
    expect(await prisma.priceRank.count({ where: { hotelId: HOTEL, rank: 1 } })).toBe(1)
  })

  it('料金ランクの更新・削除も作成と同じ鍵を待ち、更新前をロック取得後に読む', async () => {
    await prisma.priceRank.deleteMany({ where: { hotelId: HOTEL, rank: 77 } })
    const row = await prisma.priceRank.create({
      data: { tenantId: TENANT, hotelId: HOTEL, rank: 77, label: 'R77', price1P: 10000, price2P: 18000 },
    })

    const updateLock = await holdPriceRankWriteLock()
    try {
      const updating = updatePriceRankService(row.id, HOTEL, { label: 'R77更新' }).then((value) => value)
      await waitForPriceRankWriteWaiter()
      await prisma.priceRank.update({ where: { id: row.id }, data: { price1P: 12345 } })
      updateLock.releaseLock()
      const updated = await updating
      await updateLock.lockTx
      expect(updated.before.price1P).toBe(12345)
      expect(updated.after.label).toBe('R77更新')
    } finally {
      updateLock.releaseLock()
    }

    const deleteLock = await holdPriceRankWriteLock()
    try {
      const deleting = deletePriceRankService(row.id, HOTEL).then((value) => value)
      await waitForPriceRankWriteWaiter()
      await prisma.priceRank.update({ where: { id: row.id }, data: { label: 'R77削除前' } })
      deleteLock.releaseLock()
      const deleted = await deleting
      await deleteLock.lockTx
      expect(deleted.label).toBe('R77削除前')
    } finally {
      deleteLock.releaseLock()
      await prisma.priceRank.deleteMany({ where: { hotelId: HOTEL, rank: 77 } })
    }
  })

  it('競合ホテルの削除も作成と同じ鍵を待ち、削除前をロック取得後に読む', async () => {
    await prisma.competitor.deleteMany({ where: { hotelId: HOTEL, name: '削除競合' } })
    const row = await prisma.competitor.create({
      data: { tenantId: TENANT, hotelId: HOTEL, name: '削除競合', address: '変更前' },
    })

    const deleteLock = await holdCompetitorWriteLock()
    try {
      const deleting = deleteCompetitorService(row.id, HOTEL).then((value) => value)
      await waitForCompetitorWriteWaiter()
      await prisma.competitor.update({ where: { id: row.id }, data: { address: '変更後' } })
      deleteLock.releaseLock()
      const deleted = await deleting
      await deleteLock.lockTx
      expect(deleted.address).toBe('変更後')
    } finally {
      deleteLock.releaseLock()
      await prisma.competitor.deleteMany({ where: { hotelId: HOTEL, name: '削除競合' } })
    }
  })

  it('同じ部屋タイプコードを同時に作っても1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        createRoomTypeService({ hotelId: HOTEL, name: 'シングル', code: 'STD', capacity: 1, count: 10 })
      )
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(5)
    expect(rejected.every((r) => (r.reason as { statusCode?: number }).statusCode === 409)).toBe(true)
    expect(await prisma.roomType.count({ where: { hotelId: HOTEL, code: 'STD' } })).toBe(1)
  })

  it('同じ販売チャネルコードを同時に作っても1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () =>
        createSalesChannelService({ hotelId: HOTEL, code: 'RAKUTEN', name: '楽天トラベル' })
      )
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(5)
    expect(rejected.every((r) => (r.reason as { statusCode?: number }).statusCode === 400)).toBe(true)
    expect(await prisma.salesChannel.count({ where: { hotelId: HOTEL, code: 'RAKUTEN' } })).toBe(1)
  })

  it('販売チャネルの作成と別行のコード変更が同時でも1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    const existing = await prisma.salesChannel.create({
      data: { tenantId: TENANT, hotelId: HOTEL, code: 'UPDOLD', name: '変更前チャネル' },
    })
    const results = await Promise.allSettled([
      createSalesChannelService({ hotelId: HOTEL, code: 'UPDNEW', name: '新しいチャネル' }),
      updateSalesChannelService(existing.id, { hotelId: HOTEL, code: 'UPDNEW', name: '変更後チャネル' }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect((rejected[0].reason as { statusCode?: number }).statusCode).toBe(400)
    expect(await prisma.salesChannel.count({ where: { hotelId: HOTEL, code: 'UPDNEW' } })).toBe(1)
  })

  it('部屋タイプの別行を同じコードへ同時変更しても1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    await prisma.roomType.deleteMany({ where: { hotelId: HOTEL, code: { in: ['RUA', 'RUB', 'RUC'] } } })
    const firstRow = await prisma.roomType.create({
      data: { tenantId: TENANT, hotelId: HOTEL, code: 'RUA', name: '変更前A', capacity: 1, count: 1 },
    })
    const secondRow = await prisma.roomType.create({
      data: { tenantId: TENANT, hotelId: HOTEL, code: 'RUB', name: '変更前B', capacity: 1, count: 1 },
    })

    const { lockTx, releaseLock } = await holdRoomTypeLock(firstRow.id)
    try {
      const first = updateRoomTypeService(firstRow.id, HOTEL, { code: 'RUC' }).then((value) => value)
      await waitForRoomTypeLockWaiter()
      const second = updateRoomTypeService(secondRow.id, HOTEL, { code: 'RUC' }).then((value) => value)
      await new Promise((resolve) => setTimeout(resolve, 200))
      releaseLock()

      const results = await Promise.allSettled([first, second])
      await lockTx
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      expect(rejected).toHaveLength(1)
      expect((rejected[0].reason as { statusCode?: number }).statusCode).toBe(409)
      expect(await prisma.roomType.count({ where: { hotelId: HOTEL, code: 'RUC' } })).toBe(1)
    } finally {
      releaseLock()
      await prisma.roomType.deleteMany({ where: { hotelId: HOTEL, code: { in: ['RUA', 'RUB', 'RUC'] } } })
    }
  })

  it('ホテル設定の同時更新では監査ログへ渡す更新前が実際の直前の値になる', async () => {
    const originalName = '設定同時作成ホテル'
    await prisma.hotel.update({ where: { id: HOTEL }, data: { name: originalName } })

    // 先に Hotel 行をロックし、2件とも同じ初期値を読んでから書き込みを待つ順序を作る
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "Hotel" SET "updatedAt" = "updatedAt" WHERE "id" = ${HOTEL}`
      lockAcquired()
      await release
    })
    await acquired

    try {
      const first = updateHotelSettingsService(HOTEL, { name: 'ホテル更新A' })
      const second = updateHotelSettingsService(HOTEL, { name: 'ホテル更新B' })
      await new Promise((resolve) => setTimeout(resolve, 100))
      releaseLock()
      const results = await Promise.all([first, second])
      await lockTx

      const beforeNames = results.map((r) => r.before.name)
      expect(beforeNames.filter((name) => name === originalName)).toHaveLength(1)
      expect(beforeNames.filter((name) => name === 'ホテル更新A' || name === 'ホテル更新B')).toHaveLength(1)
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
    }
  })
})
