import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

// データの古さのアラート（P2-1）の統合テスト。取り込みが止まったホテルにはアラートを開き、
// デモ・トライアルのホテル（取り込みが無いのが当たり前）には出さない。
// DATABASE_URL が無ければスキップする。データはプレフィクス dftest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'dftest'
const TODAY = new Date('2026-12-08T00:00:00Z')

describeIntegration('データの古さのアラート', () => {
  let prisma: PrismaClient
  let check: typeof import('../services/dataFreshnessService.js').checkDataFreshnessService

  async function cleanup() {
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
  }

  async function hotelWithOldBookings(id: string, trialExpiresAt: Date | null) {
    await prisma.tenant.create({ data: { id, code: id, name: id, trialExpiresAt } })
    await prisma.hotel.create({ data: { id: `${id}-hotel`, tenantId: id, name: id, totalRooms: 50 } })
    await prisma.bookingCurveData.create({
      data: { tenantId: id, hotelId: `${id}-hotel`, stayDate: new Date('2026-12-20T00:00:00Z'), daysBefore: 17, roomsBooked: 10, capturedAt: new Date('2026-12-01T00:00:00Z') },
    })
    return `${id}-hotel`
  }

  const openAlerts = (hotelId: string) =>
    prisma.alert.count({ where: { hotelId, ruleKey: 'DATA_STALE', status: { in: ['OPEN', 'ACKNOWLEDGED'] } } })

  beforeAll(async () => {
    prisma = new PrismaClient()
    check = (await import('../services/dataFreshnessService.js')).checkDataFreshnessService
    await cleanup()
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('取り込みが止まったホテルにはアラートを開く', async () => {
    const hotelId = await hotelWithOldBookings(`${PREFIX}-live`, null)
    const result = await check(hotelId, TODAY)
    expect(result.staleBooking).toBe(true)
    expect(await openAlerts(hotelId)).toBe(1)
  })

  it('古い範囲の予約明細を取り込み直しても、予約の取得が新しいことにしない', async () => {
    const hotelId = await hotelWithOldBookings(`${PREFIX}-reimport`, null)
    await prisma.reservation.create({
      data: {
        tenantId: `${PREFIX}-reimport`,
        hotelId,
        bookedDate: new Date('2026-12-01T00:00:00Z'),
        checkInDate: new Date('2026-12-20T00:00:00Z'),
        nights: 1,
        rooms: 1,
        updatedAt: new Date('2026-12-08T01:00:00Z'),
      },
    })

    const result = await check(hotelId, TODAY)
    expect(result.staleBooking).toBe(true)
    expect(result.bookingAgeDays).toBe(7)
  })

  it('室料不明でも販売室数のある日は実績の取り込みがある日として扱う', async () => {
    const hotelId = await hotelWithOldBookings(`${PREFIX}-sold-only`, null)
    await prisma.bookingCurveData.updateMany({
      where: { hotelId },
      data: { capturedAt: new Date('2026-12-08T00:00:00Z') },
    })
    await prisma.dailyData.create({
      data: {
        tenantId: `${PREFIX}-sold-only`,
        hotelId,
        date: new Date('2026-12-07T00:00:00Z'),
        soldRooms: 10,
      },
    })

    const result = await check(hotelId, TODAY)
    expect(result.latestActualDate).toEqual(new Date('2026-12-07T00:00:00Z'))
    expect(result.staleActuals).toBe(false)
  })

  it('トライアル（デモデータ）のホテルには出さない', async () => {
    const hotelId = await hotelWithOldBookings(`${PREFIX}-trial`, new Date('2027-01-31T00:00:00Z'))
    const result = await check(hotelId, TODAY)
    expect(result.reasons).toEqual([])
    expect(await openAlerts(hotelId)).toBe(0)
  })
})
