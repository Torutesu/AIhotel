import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

const originalDatabaseUrl = process.env.DATABASE_URL
const hasDatabase = Boolean(originalDatabaseUrl)
if (originalDatabaseUrl) {
  // サービス層のシングルトン PrismaClient が1接続だけを使う状態で試す。
  // transaction の外へ出る読み込みが残ると、このテストはロック保持中に接続待ちで止まる
  process.env.DATABASE_URL = `${originalDatabaseUrl}${originalDatabaseUrl.includes('?') ? '&' : '?'}connection_limit=1`
}
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'ripool'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`

describeIntegration('予約明細取り込みの接続プール', () => {
  let prisma: PrismaClient

  beforeAll(async () => {
    prisma = new PrismaClient({ datasources: { db: { url: originalDatabaseUrl } } })
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: TENANT } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: HOTEL, totalRooms: 10 } })
  })

  afterAll(async () => {
    if (prisma) {
      await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
      await prisma.$disconnect()
    }
    const { prisma: servicePrisma } = await import('../lib/prisma.js')
    await servicePrisma.$disconnect()
    if (originalDatabaseUrl) process.env.DATABASE_URL = originalDatabaseUrl
  })

  it('connection_limit=1 でも予約明細の取り込みが完了する', async () => {
    const { importReservationsService } = await import('../services/otbImportService.js')
    const outcome = await Promise.race([
      importReservationsService({
        hotelId: HOTEL,
        mode: 'replace',
        stayFrom: '2026-11-10',
        stayTo: '2026-11-10',
        rows: [{ bookedDate: '2026-11-01', checkInDate: '2026-11-10', nights: 1, rooms: 1 }],
      }).then(() => 'done' as const),
      new Promise<'timeout'>((resolve) => setTimeout(() => resolve('timeout'), 5_000)),
    ])
    expect(outcome).toBe('done')
  }, 10_000)
})
