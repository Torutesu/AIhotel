import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

// 予約明細の同時取り込み（P0-5）の統合テスト。
// 予約番号で更新する取り込みが重なっても、片方の予約を抜いた推移を残さないこと、
// replace が重なっても削除→作成が組み合わさって両方の明細を残さないことを確かめる。
// DATABASE_URL が無ければスキップする。データはプレフィクス rirace で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'rirace'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`

const rows = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => ({
    reservationCode: `${prefix}-${i}`,
    bookedDate: '2026-10-01',
    checkInDate: '2026-11-10',
    nights: 1,
    rooms: 1,
  }))

describeIntegration('予約明細の同時取り込み', () => {
  let prisma: PrismaClient
  let importReservations: typeof import('../services/otbImportService.js').importReservationsService

  beforeAll(async () => {
    prisma = new PrismaClient()
    importReservations = (await import('../services/otbImportService.js')).importReservationsService
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: TENANT } })
    await prisma.hotel.create({ data: { id: HOTEL, tenantId: TENANT, name: HOTEL, totalRooms: 300 } })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
    await prisma.$disconnect()
  })

  it('upsert が同時に走っても、両方の予約を合わせた推移を残す', async () => {
    const input = (prefix: string) => ({
      hotelId: HOTEL,
      mode: 'upsert' as const,
      stayFrom: '2026-11-10',
      stayTo: '2026-11-10',
      rows: rows(prefix, 80),
    })

    await Promise.all([importReservations(input('UA')), importReservations(input('UB'))])

    expect(await prisma.reservation.count({ where: { hotelId: HOTEL } })).toBe(160)
    const point = await prisma.bookingCurveData.findUniqueOrThrow({
      where: {
        hotelId_stayDate_daysBefore: {
          hotelId: HOTEL,
          stayDate: new Date('2026-11-10T00:00:00Z'),
          daysBefore: 0,
        },
      },
    })
    expect(point.roomsBooked).toBe(160)
  })

  it('replace が同時に走っても、最後の1回分だけを残す', async () => {
    await prisma.reservation.deleteMany({ where: { hotelId: HOTEL } })
    const input = (prefix: string) => ({
      hotelId: HOTEL,
      mode: 'replace' as const,
      stayFrom: '2026-11-10',
      stayTo: '2026-11-10',
      rows: rows(prefix, 40),
    })

    await Promise.all([importReservations(input('RA')), importReservations(input('RB'))])

    const saved = await prisma.reservation.findMany({ where: { hotelId: HOTEL }, select: { reservationCode: true } })
    expect(saved).toHaveLength(40)
    const prefixes = new Set(saved.map((r) => r.reservationCode?.slice(0, 2)))
    expect(prefixes.size).toBe(1)
    expect(['RA', 'RB']).toContain([...prefixes][0])
  })
})
