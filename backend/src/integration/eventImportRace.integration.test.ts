import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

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
  let updateEvent: typeof import('../services/eventsService.js').updateEventService

  beforeAll(async () => {
    prisma = new PrismaClient()
    ;({ importEventsService: importEvents, updateEventService: updateEvent } = await import('../services/eventsService.js'))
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
})
