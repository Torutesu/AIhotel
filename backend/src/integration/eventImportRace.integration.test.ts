import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient, type Prisma } from '@prisma/client'

// イベント取り込みの同時実行と、人が編集したイベントの出どころ（D-13）の統合テスト。
// DATABASE_URL が無ければスキップする。データはプレフィクス eirace で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'eirace'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`

describeIntegration('イベント取り込みの同時実行と編集の保護', () => {
  let prisma: PrismaClient
  let importEvents: typeof import('../services/eventsService.js').importEventsService
  let createEvent: typeof import('../services/eventsService.js').createEventService
  let updateEvent: typeof import('../services/eventsService.js').updateEventService
  let deleteEvent: typeof import('../services/eventsService.js').deleteEventService
  let importNewHotels: typeof import('../services/newHotelsService.js').importNewHotelsService
  let updateNewHotel: typeof import('../services/newHotelsService.js').updateNewHotelService
  let saveAgentFindings: typeof import('../services/externalSignals/agent/save.js').saveAgentFindings

  beforeAll(async () => {
    prisma = new PrismaClient()
    ;({ importEventsService: importEvents, createEventService: createEvent, updateEventService: updateEvent, deleteEventService: deleteEvent } = await import('../services/eventsService.js'))
    ;({ importNewHotelsService: importNewHotels, updateNewHotelService: updateNewHotel } = await import('../services/newHotelsService.js'))
    ;({ saveAgentFindings } = await import('../services/externalSignals/agent/save.js'))
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: TENANT } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: HOTEL, totalRooms: 50 } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
    await prisma.$disconnect()
  })

  it('同じイベントを同時に取り込んでも1件だけにする', async () => {
    const input = {
      hotelId: HOTEL,
      rows: [
        {
          name: '同時取込テストのイベント',
          type: 'festival',
          startDate: '2030-05-01',
          endDate: '2030-05-02',
          expectedImpact: 'high' as const,
        },
      ],
    }
    await Promise.all(Array.from({ length: 6 }, () => importEvents(input, 'test-user')))
    expect(await prisma.event.count({ where: { hotelId: HOTEL, name: '同時取込テストのイベント' } })).toBe(1)
  })

  it('同じ名前・同じ開始日のイベントは画面から重複登録できない', async () => {
    await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '重複登録を止めるイベント',
        type: 'festival',
        startDate: new Date('2030-05-01T00:00:00Z'),
        endDate: new Date('2030-05-02T00:00:00Z'),
      },
    })

    await expect(createEvent({
      hotelId: HOTEL,
      name: '重複登録を止めるイベント',
      type: 'concert',
      startDate: new Date('2030-05-01T00:00:00Z'),
      endDate: new Date('2030-05-01T00:00:00Z'),
    }, 'test-user')).rejects.toMatchObject({ statusCode: 400 })
    expect(await prisma.event.count({ where: { hotelId: HOTEL, name: '重複登録を止めるイベント' } })).toBe(1)
  })

  it('別のイベントを同じ名前・同じ開始日へは変更できない', async () => {
    const target = await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '重複させない変更先',
        type: 'festival',
        startDate: new Date('2030-05-03T00:00:00Z'),
        endDate: new Date('2030-05-03T00:00:00Z'),
      },
    })

    await expect(updateEvent(target.id, HOTEL, {
      name: '重複登録を止めるイベント',
      startDate: new Date('2030-05-01T00:00:00Z'),
    })).rejects.toMatchObject({ statusCode: 400 })
    expect(await prisma.event.findUniqueOrThrow({ where: { id: target.id } })).toMatchObject({
      name: '重複させない変更先',
      startDate: new Date('2030-05-03T00:00:00Z'),
    })
  })

  it('同じ名前・同じ開始日のイベントが既に複数あるときは取り込まない', async () => {
    await prisma.event.createMany({
      data: [1, 2].map((n) => ({
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '既存が重複しているイベント',
        type: 'festival',
        startDate: new Date('2030-05-04T00:00:00Z'),
        endDate: new Date('2030-05-04T00:00:00Z'),
        description: `残す${n}`,
      })),
    })

    await expect(importEvents({
      hotelId: HOTEL,
      rows: [{
        name: '既存が重複しているイベント',
        type: 'festival',
        startDate: '2030-05-04',
        endDate: '2030-05-05',
        description: '取り込みの内容',
      }],
    }, 'test-user')).rejects.toMatchObject({ statusCode: 400 })
    expect(await prisma.event.count({ where: { hotelId: HOTEL, name: '既存が重複しているイベント', description: '取り込みの内容' } })).toBe(0)
    expect(await prisma.event.count({ where: { hotelId: HOTEL, name: '既存が重複しているイベント' } })).toBe(2)
  })

  it('削除も登録・取り込みと同じ鍵で直列化する', async () => {
    const event = await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '直列化して削除するイベント',
        type: 'festival',
        startDate: new Date('2030-05-05T00:00:00Z'),
        endDate: new Date('2030-05-05T00:00:00Z'),
      },
    })

    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('event-write'), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await acquired

    try {
      let settled = false
      const deleting = deleteEvent(event.id, HOTEL).then((result) => {
        settled = true
        return result
      })
      await new Promise((resolve) => setTimeout(resolve, 200))
      expect(settled).toBe(false)
      releaseLock()
      await deleting
      await lockTx
      expect(await prisma.event.count({ where: { id: event.id } })).toBe(0)
    } finally {
      releaseLock()
      await prisma.event.deleteMany({ where: { id: event.id } })
    }
  })

  it('取り込みがロックを待っている間に同じイベントが作られても作成・更新件数がずれない', async () => {
    const input = {
      hotelId: HOTEL,
      rows: [{
        name: 'ロック待ちに作られるイベント',
        type: 'festival',
        startDate: '2030-06-01',
        endDate: '2030-06-01',
        expectedImpact: 'medium' as const,
      }],
    }
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('event-write'), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await acquired

    const importing = importEvents(input, 'test-user')
    for (let i = 0; i < 100; i++) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('event-write')
          AND objid = hashtext(${HOTEL})
          AND NOT granted
      `
      if (waiting.length > 0) break
      if (i === 99) throw new Error('イベント取り込みがロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: 'ロック待ちに作られるイベント',
        type: 'festival',
        startDate: new Date('2030-06-01T00:00:00Z'),
        endDate: new Date('2030-06-01T00:00:00Z'),
      },
    })
    releaseLock()
    const result = await importing
    await lockTx

    expect(result).toMatchObject({ total: 1, created: 0, updated: 1 })
  })

  it('開始日と終了日を同時に更新しても期間が逆転しない', async () => {
    const event = await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '同時編集するイベント',
        type: 'festival',
        startDate: new Date('2030-05-10T00:00:00Z'),
        endDate: new Date('2030-05-20T00:00:00Z'),
      },
    })

    const results = await Promise.allSettled([
      updateEvent(event.id, HOTEL, { startDate: new Date('2030-05-15T00:00:00Z') }),
      updateEvent(event.id, HOTEL, { endDate: new Date('2030-05-12T00:00:00Z') }),
    ])

    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)
    const after = await prisma.event.findUniqueOrThrow({ where: { id: event.id } })
    expect(after.startDate <= after.endDate).toBe(true)
  })

  it('AI収集のイベントを人が編集すると、人が管理する行になる', async () => {
    const event = await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: 'AI収集を編集するイベント',
        type: 'festival',
        startDate: new Date('2030-05-10T00:00:00Z'),
        endDate: new Date('2030-05-11T00:00:00Z'),
        source: 'agent',
        sourceUrl: 'https://example.com/event',
      },
    })

    const { after } = await updateEvent(event.id, HOTEL, { description: '人が修正した内容' })
    expect(after).toMatchObject({ source: 'manual', sourceUrl: null, description: '人が修正した内容' })
  })

  it('AI収集のイベントを内容を変えずに保存しても、AI収集の行のままにする', async () => {
    const event = await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '内容を変えずに保存するイベント',
        type: 'festival',
        startDate: new Date('2030-05-10T00:00:00Z'),
        endDate: new Date('2030-05-11T00:00:00Z'),
        expectedImpact: 'medium',
        source: 'agent',
        sourceUrl: 'https://example.com/unchanged-event',
      },
    })

    const { after } = await updateEvent(event.id, HOTEL, {
      name: '内容を変えずに保存するイベント',
      type: 'festival',
      startDate: new Date('2030-05-10T00:00:00Z'),
      endDate: new Date('2030-05-11T00:00:00Z'),
      expectedImpact: 'medium',
    })
    expect(after).toMatchObject({ source: 'agent', sourceUrl: 'https://example.com/unchanged-event' })
  })

  it('変更のないイベント保存の途中にAI更新が入っても、古い値で上書きしない', async () => {
    const event = await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '保存中にAI更新されるイベント',
        type: 'festival',
        startDate: new Date('2030-05-10T00:00:00Z'),
        endDate: new Date('2030-05-11T00:00:00Z'),
        description: '画面に残っている古い内容',
        source: 'agent',
        sourceUrl: 'https://example.com/before-refresh-event',
      },
    })
    const servicePrisma = (await import('../lib/prisma.js')).prisma
    type TxCallback = (tx: Prisma.TransactionClient) => Promise<unknown>
    const mutablePrisma = servicePrisma as unknown as { $transaction: unknown }
    const originalTransaction = mutablePrisma.$transaction
    const callOriginalTransaction = originalTransaction as (fn: TxCallback) => Promise<unknown>
    let externalRefresh: Promise<unknown> | null = null
    mutablePrisma.$transaction = async (fn: TxCallback) => callOriginalTransaction.call(servicePrisma, async (tx) => {
      const mutableEvent = tx.event as unknown as { updateMany: unknown }
      const originalUpdateMany = mutableEvent.updateMany
      const callOriginalUpdateMany = originalUpdateMany as (this: unknown, args: unknown) => Promise<unknown>
      mutableEvent.updateMany = async (args: unknown) => {
        if (!externalRefresh) {
          externalRefresh = prisma.event.update({
            where: { id: event.id },
            data: { description: 'AIの新しい内容', sourceUrl: 'https://example.com/refreshed-event' },
          })
          // ロックが無ければこの更新が先に終わり、人の保存が古い値を後から書く順序になる
          await Promise.race([externalRefresh, new Promise((resolve) => setTimeout(resolve, 100))])
        }
        return callOriginalUpdateMany.call(tx.event, args)
      }
      return fn(tx)
    })

    try {
      await updateEvent(event.id, HOTEL, { description: '画面に残っている古い内容' })
      expect(externalRefresh).not.toBeNull()
      await externalRefresh
      expect(await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
        description: 'AIの新しい内容',
        source: 'agent',
        sourceUrl: 'https://example.com/refreshed-event',
      })
    } finally {
      mutablePrisma.$transaction = originalTransaction
    }
  })

  it('人の編集とエージェント保存が同時でも、人が直したイベントを上書きしない', async () => {
    const event = await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '同時に人が直すイベント',
        type: 'festival',
        startDate: new Date('2030-05-10T00:00:00Z'),
        endDate: new Date('2030-05-11T00:00:00Z'),
        description: 'エージェントの古い内容',
        source: 'agent',
        sourceUrl: 'https://example.com/race-event',
      },
    })

    // 人の更新→エージェントの更新の順に行ロックを待たせ、エージェントが読んだ source=agent が途中で manual に変わる順序を作る
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "Event" SET "updatedAt" = "updatedAt" WHERE "id" = ${event.id}`
      lockAcquired()
      await release
    })
    await acquired

    const human = updateEvent(event.id, HOTEL, { description: '人が修正した内容' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const agent = saveAgentFindings({ id: HOTEL, tenantId: TENANT }, {
      events: [{
        name: '同時に人が直すイベント',
        type: 'festival',
        startDate: '2030-05-10',
        endDate: '2030-05-11',
        location: null,
        expectedImpact: 'medium',
        description: 'エージェントの新しい内容',
        sourceUrl: 'https://example.com/race-event',
        excludeFromHistory: false,
      }],
      newHotelOpenings: [],
      marketSignals: [],
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    releaseLock()
    await human
    await agent
    await lockTx

    expect(await prisma.event.findUniqueOrThrow({ where: { id: event.id } })).toMatchObject({
      description: '人が修正した内容',
      source: 'manual',
      sourceUrl: null,
    })
  })

  it('AI収集のイベントをCSVで上書きすると、人が管理する行になる', async () => {
    await prisma.event.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: 'AI収集をCSVで直すイベント',
        type: 'festival',
        startDate: new Date('2030-06-01T00:00:00Z'),
        endDate: new Date('2030-06-01T00:00:00Z'),
        source: 'agent',
        sourceUrl: 'https://example.com/csv-event',
      },
    })

    await importEvents({
      hotelId: HOTEL,
      rows: [
        {
          name: 'AI収集をCSVで直すイベント',
          type: 'festival',
          startDate: '2030-06-01',
          endDate: '2030-06-02',
          expectedImpact: 'medium' as const,
        },
      ],
    }, 'test-user')

    expect(await prisma.event.findFirstOrThrow({ where: { hotelId: HOTEL, name: 'AI収集をCSVで直すイベント' } })).toMatchObject({
      source: 'manual',
      sourceUrl: null,
      endDate: new Date('2030-06-02T00:00:00Z'),
    })
  })

  it('AI収集の新規ホテルを人が編集すると、人が管理する行になる', async () => {
    const row = await prisma.newHotelOpening.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: 'AI収集を編集するホテル',
        openingDate: new Date('2030-07-01T00:00:00Z'),
        source: 'agent',
        sourceUrl: 'https://example.com/hotel',
      },
    })

    const { after } = await updateNewHotel(row.id, HOTEL, { notes: '人が修正した内容' })
    expect(after).toMatchObject({ source: 'manual', sourceUrl: null, notes: '人が修正した内容' })
  })

  it('AI収集の新規ホテルを内容を変えずに保存しても、AI収集の行のままにする', async () => {
    const row = await prisma.newHotelOpening.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '内容を変えずに保存するホテル',
        openingDate: new Date('2030-07-01T00:00:00Z'),
        rooms: 100,
        source: 'agent',
        sourceUrl: 'https://example.com/unchanged-hotel',
      },
    })

    const { after } = await updateNewHotel(row.id, HOTEL, {
      name: '内容を変えずに保存するホテル',
      openingDate: new Date('2030-07-01T00:00:00Z'),
      rooms: 100,
    })
    expect(after).toMatchObject({ source: 'agent', sourceUrl: 'https://example.com/unchanged-hotel' })
  })

  it('変更のない新規ホテル保存の途中にAI更新が入っても、古い値で上書きしない', async () => {
    const row = await prisma.newHotelOpening.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '保存中にAI更新されるホテル',
        openingDate: new Date('2030-07-01T00:00:00Z'),
        rooms: 100,
        source: 'agent',
        sourceUrl: 'https://example.com/before-refresh-hotel',
      },
    })
    const servicePrisma = (await import('../lib/prisma.js')).prisma
    type TxCallback = (tx: Prisma.TransactionClient) => Promise<unknown>
    const mutablePrisma = servicePrisma as unknown as { $transaction: unknown }
    const originalTransaction = mutablePrisma.$transaction
    const callOriginalTransaction = originalTransaction as (fn: TxCallback) => Promise<unknown>
    let externalRefresh: Promise<unknown> | null = null
    mutablePrisma.$transaction = async (fn: TxCallback) => callOriginalTransaction.call(servicePrisma, async (tx) => {
      const mutableNewHotel = tx.newHotelOpening as unknown as { updateMany: unknown }
      const originalUpdateMany = mutableNewHotel.updateMany
      const callOriginalUpdateMany = originalUpdateMany as (this: unknown, args: unknown) => Promise<unknown>
      mutableNewHotel.updateMany = async (args: unknown) => {
        if (!externalRefresh) {
          externalRefresh = prisma.newHotelOpening.update({
            where: { id: row.id },
            data: { rooms: 120, sourceUrl: 'https://example.com/refreshed-hotel' },
          })
          // ロックが無ければこの更新が先に終わり、人の保存が古い値を後から書く順序になる
          await Promise.race([externalRefresh, new Promise((resolve) => setTimeout(resolve, 100))])
        }
        return callOriginalUpdateMany.call(tx.newHotelOpening, args)
      }
      return fn(tx)
    })

    try {
      await updateNewHotel(row.id, HOTEL, { rooms: 100 })
      expect(externalRefresh).not.toBeNull()
      await externalRefresh
      expect(await prisma.newHotelOpening.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
        rooms: 120,
        source: 'agent',
        sourceUrl: 'https://example.com/refreshed-hotel',
      })
    } finally {
      mutablePrisma.$transaction = originalTransaction
    }
  })

  it('人の編集とエージェント保存が同時でも、人が直した新規ホテルを上書きしない', async () => {
    const row = await prisma.newHotelOpening.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: '同時に人が直すホテル',
        openingDate: new Date('2030-07-01T00:00:00Z'),
        rooms: 100,
        notes: 'エージェントの古い内容',
        source: 'agent',
        sourceUrl: 'https://example.com/race-hotel',
      },
    })

    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "NewHotelOpening" SET "updatedAt" = "updatedAt" WHERE "id" = ${row.id}`
      lockAcquired()
      await release
    })
    await acquired

    const human = updateNewHotel(row.id, HOTEL, { notes: '人が修正した内容' })
    await new Promise((resolve) => setTimeout(resolve, 50))
    const agent = saveAgentFindings({ id: HOTEL, tenantId: TENANT }, {
      events: [],
      newHotelOpenings: [{
        name: '同時に人が直すホテル',
        openingDate: '2030-07-01',
        rooms: 120,
        category: null,
        location: null,
        distanceKm: null,
        expectedImpact: 'medium',
        notes: 'エージェントの新しい内容',
        sourceUrl: 'https://example.com/race-hotel',
      }],
      marketSignals: [],
    })
    await new Promise((resolve) => setTimeout(resolve, 50))
    releaseLock()
    await human
    await agent
    await lockTx

    expect(await prisma.newHotelOpening.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      rooms: 100,
      notes: '人が修正した内容',
      source: 'manual',
      sourceUrl: null,
    })
  })

  it('AI収集の新規ホテルをCSVで上書きすると、人が管理する行になる', async () => {
    await prisma.newHotelOpening.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: 'AI収集をCSVで直すホテル',
        openingDate: new Date('2030-08-01T00:00:00Z'),
        source: 'agent',
        sourceUrl: 'https://example.com/csv-hotel',
      },
    })

    await importNewHotels({
      hotelId: HOTEL,
      rows: [{ name: 'AI収集をCSVで直すホテル', openingDate: '2030-08-01', rooms: 120 }],
    }, 'test-user')

    expect(await prisma.newHotelOpening.findFirstOrThrow({ where: { hotelId: HOTEL, name: 'AI収集をCSVで直すホテル' } })).toMatchObject({
      source: 'manual',
      sourceUrl: null,
      rooms: 120,
    })
  })

  it('新規ホテル取り込みがロックを待っている間に同じ行が作られても作成・更新件数がずれない', async () => {
    const input = {
      hotelId: HOTEL,
      rows: [{ name: 'ロック待ちに作られる新規ホテル', openingDate: '2030-09-01', rooms: 180 }],
    }
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('new-hotel-write'), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await acquired

    const importing = importNewHotels(input, 'test-user')
    for (let i = 0; i < 100; i++) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('new-hotel-write')
          AND objid = hashtext(${HOTEL})
          AND NOT granted
      `
      if (waiting.length > 0) break
      if (i === 99) throw new Error('新規ホテル取り込みがロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await prisma.newHotelOpening.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        name: 'ロック待ちに作られる新規ホテル',
        openingDate: new Date('2030-09-01T00:00:00Z'),
        rooms: 180,
      },
    })
    releaseLock()
    const result = await importing
    await lockTx

    expect(result).toMatchObject({ total: 1, created: 0, updated: 1 })
  })

  it('複数行の新規ホテル取り込みは、入力が逆順でも開業日・名前の順に書く', async () => {
    const servicePrisma = (await import('../lib/prisma.js')).prisma
    type TxCallback = (tx: Prisma.TransactionClient) => Promise<unknown>
    const mutablePrisma = servicePrisma as unknown as { $transaction: unknown }
    const originalTransaction = mutablePrisma.$transaction
    const callOriginalTransaction = originalTransaction as (fn: TxCallback, options?: unknown) => Promise<unknown>
    const written: string[] = []
    mutablePrisma.$transaction = async (fn: TxCallback, options?: unknown) => callOriginalTransaction.call(servicePrisma, async (tx) => {
      const mutableNewHotel = tx.newHotelOpening as unknown as { upsert: unknown }
      const originalUpsert = mutableNewHotel.upsert
      const callOriginalUpsert = originalUpsert as (this: unknown, args: {
        where: { hotelId_name_openingDate: { name: string } }
      }) => Promise<unknown>
      mutableNewHotel.upsert = async (args: {
        where: { hotelId_name_openingDate: { name: string } }
      }) => {
        written.push(args.where.hotelId_name_openingDate.name)
        return callOriginalUpsert.call(tx.newHotelOpening, args)
      }
      return fn(tx)
    }, options)

    try {
      await importNewHotels({
        hotelId: HOTEL,
        rows: [
          { name: '順序ホテルB', openingDate: '2030-09-02' },
          { name: '順序ホテルA', openingDate: '2030-09-01' },
        ],
      }, 'test-user')
      expect(written).toEqual(['順序ホテルA', '順序ホテルB'])
    } finally {
      mutablePrisma.$transaction = originalTransaction
    }
  })
})
