import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { addUtcDays, todayJst } from '../lib/date.js'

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
  let importOtb: typeof import('../services/otbImportService.js').importOtbService
  let importBookingCurve: typeof import('../services/otbImportService.js').importBookingCurveService

  beforeAll(async () => {
    prisma = new PrismaClient()
    const service = await import('../services/otbImportService.js')
    importReservations = service.importReservationsService
    importOtb = service.importOtbService
    importBookingCurve = service.importBookingCurveService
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

  it('OTB が同時に走っても、作成・更新件数をロック後の状態で返す', async () => {
    const today = todayJst()
    const input = {
      hotelId: HOTEL,
      rows: Array.from({ length: 80 }, (_, i) => ({
        stayDate: addUtcDays(today, 30 + i).toISOString().slice(0, 10),
        roomsBooked: 1,
      })),
    }

    const results = await Promise.all([importOtb(input), importOtb(input)])

    expect(results.map((r) => `${r.created}:${r.updated}`).sort()).toEqual(['0:80', '80:0'])
  })

  it('過去の予約積上が同時に走っても、作成・更新件数をロック後の状態で返す', async () => {
    const today = todayJst()
    const input = {
      hotelId: HOTEL,
      rows: Array.from({ length: 80 }, (_, i) => ({
        stayDate: addUtcDays(today, 130 + i).toISOString().slice(0, 10),
        daysBefore: 130 + i,
        roomsBooked: 1,
      })),
    }

    const results = await Promise.all([importBookingCurve(input), importBookingCurve(input)])

    expect(results.map((r) => `${r.created}:${r.updated}`).sort()).toEqual(['0:80', '80:0'])
  })
})
