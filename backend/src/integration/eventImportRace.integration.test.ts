import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

// イベント取り込みの同時実行（D-13）の統合テスト。
// 手動CSV・連携アプリからの再送が重なっても、同じ名前・同じ開始日のイベントが2件できないことを確かめる。
// DATABASE_URL が無ければスキップする。データはプレフィクス eirace で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'eirace'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`

describeIntegration('イベント取り込みの同時実行', () => {
  let prisma: PrismaClient
  let importEvents: typeof import('../services/eventsService.js').importEventsService

  beforeAll(async () => {
    prisma = new PrismaClient()
    importEvents = (await import('../services/eventsService.js')).importEventsService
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
})
