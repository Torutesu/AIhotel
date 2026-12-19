import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { countStaleReservationCaptures, purgeStaleReservationCapturesService } from '../services/reservationCaptureService.js'

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'capture-retention-tenant'
const HOTEL = 'capture-retention-hotel'

// 予約スナップショットの受けかたは、確定後の観測を予約残高比較のため残す一方、
// 未完の受信だけを PC の outbox と同じ14日で消す。明細本文を載せた chunk も cascade で残さない。
describeIntegration('予約スナップショットの未完受信の保持', () => {
  let prisma: PrismaClient

  beforeAll(async () => {
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '保持テストテナント' } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: '保持テストホテル', totalRooms: 10 } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('14日を過ぎた未完だけを100件ずつ消し、確定・保管済みと14日以内は残す', async () => {
    const now = new Date('2027-01-20T00:00:00.000Z')
    const old = new Date(now.getTime() - 15 * 86_400_000)
    const recent = new Date(now.getTime() - 13 * 86_400_000)
    const capturedAt = new Date('2027-01-01T00:00:00.000Z')
    const stayFrom = new Date('2027-02-01T00:00:00.000Z')
    const stayTo = new Date('2027-02-02T00:00:00.000Z')

    await prisma.reservationCapture.createMany({
      data: Array.from({ length: 101 }, (_, index) => ({
        id: `capture-retention-stale-${index}`,
        tenantId: TENANT,
        hotelId: HOTEL,
        runId: `stale-${index}`,
        capturedAt,
        stayFrom,
        stayTo,
        expectedChunks: 1,
        status: 'STAGING',
        createdAt: old,
      })),
    })
    await prisma.reservationCapture.createMany({
      data: [
        { id: 'capture-retention-recent', tenantId: TENANT, hotelId: HOTEL, runId: 'recent', capturedAt, stayFrom, stayTo, expectedChunks: 1, status: 'STAGING', createdAt: recent },
        { id: 'capture-retention-applied', tenantId: TENANT, hotelId: HOTEL, runId: 'applied', capturedAt, stayFrom, stayTo, expectedChunks: 1, status: 'APPLIED', createdAt: old },
        { id: 'capture-retention-archived', tenantId: TENANT, hotelId: HOTEL, runId: 'archived', capturedAt, stayFrom, stayTo, expectedChunks: 1, status: 'ARCHIVED', createdAt: old },
      ],
    })
    const captureIds = await prisma.reservationCapture.findMany({ where: { hotelId: HOTEL }, select: { id: true } })
    await prisma.reservationCaptureChunk.createMany({
      data: captureIds.map(({ id }) => ({
        tenantId: TENANT,
        captureId: id,
        index: 0,
        hash: id,
        rows: [{ reservationCode: 'KEEP-NO-LONGER-THAN-NEEDED', rooms: 1 }],
      })),
    })

    expect(await countStaleReservationCaptures(now)).toBe(101)
    const result = await purgeStaleReservationCapturesService(now)

    expect(result).toEqual({ deleted: 101, olderThanDays: 14 })
    const remaining = await prisma.reservationCapture.findMany({ where: { hotelId: HOTEL }, orderBy: { id: 'asc' }, include: { chunks: true } })
    expect(remaining.map((row) => row.id)).toEqual([
      'capture-retention-applied',
      'capture-retention-archived',
      'capture-retention-recent',
    ])
    expect(remaining.every((row) => row.chunks.length === 1)).toBe(true)
    expect(await prisma.reservationCaptureChunk.count({ where: { tenantId: TENANT } })).toBe(3)
  })
})
