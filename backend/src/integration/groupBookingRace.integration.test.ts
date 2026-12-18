import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { PrismaClient } from '@prisma/client'

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const TENANT = 'grace-tenant'
const HOTEL = 'grace-hotel'

const base = {
  name: '同時登録団体',
  stayStartDate: '2030-05-10',
  stayEndDate: '2030-05-11',
  rooms: 1,
}

describeIntegration('団体コードの同時作成', () => {
  let prisma: PrismaClient
  let createGroupBookingService: typeof import('../services/groupBookingService.js').createGroupBookingService
  let updateGroupBookingService: typeof import('../services/groupBookingService.js').updateGroupBookingService
  let importGroupBookingsService: typeof import('../services/groupBookingService.js').importGroupBookingsService

  beforeAll(async () => {
    ;({ createGroupBookingService, updateGroupBookingService, importGroupBookingsService } = await import('../services/groupBookingService.js'))
    prisma = new PrismaClient()
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '団体同時作成テナント' } })
    await prisma.hotel.create({
      data: { id: HOTEL, tenantId: TENANT, name: '団体同時作成ホテル', totalRooms: 100 },
    })
  })

  afterAll(async () => {
    if (!prisma) return
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
    await prisma.$disconnect()
  })

  it('同じ団体コードを同時に作っても1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 6 }, () => createGroupBookingService({ hotelId: HOTEL, code: 'GRACE', ...base }))
    )
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(5)
    expect(rejected.every((r) => (r.reason as { statusCode?: number }).statusCode === 400)).toBe(true)
    expect(await prisma.groupBooking.count({ where: { hotelId: HOTEL, code: 'GRACE' } })).toBe(1)
  })

  it('団体の作成と別行のコード変更が同時でも1件だけ成功し、残りは500ではなく重複エラーになる', async () => {
    const existing = await prisma.groupBooking.create({
      data: { tenantId: TENANT, hotelId: HOTEL, code: 'GOLD', ...base, stayStartDate: new Date(base.stayStartDate), stayEndDate: new Date(base.stayEndDate) },
    })
    const results = await Promise.allSettled([
      createGroupBookingService({ hotelId: HOTEL, code: 'GNEW', ...base }),
      updateGroupBookingService(existing.id, { hotelId: HOTEL, code: 'GNEW', ...base }),
    ])
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1)
    const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
    expect(rejected).toHaveLength(1)
    expect((rejected[0].reason as { statusCode?: number }).statusCode).toBe(400)
    expect(await prisma.groupBooking.count({ where: { hotelId: HOTEL, code: 'GNEW' } })).toBe(1)
  })

  it('取り込みがロックを待っている間に同じ団体が作られても作成・更新件数がずれない', async () => {
    const input = {
      hotelId: HOTEL,
      rows: [{ code: 'GWAIT', ...base }],
    }
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const release = new Promise<void>((resolve) => {
      releaseLock = resolve
    })
    const acquired = new Promise<void>((resolve) => {
      lockAcquired = resolve
    })
    const holder = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('group-booking-write'), hashtext(${HOTEL}))`
      lockAcquired()
      await release
    })
    await acquired

    const importing = importGroupBookingsService(input)
    for (let i = 0; i < 100; i++) {
      const waiting = await prisma.$queryRaw<Array<{ granted: boolean }>>`
        SELECT granted
        FROM pg_locks
        WHERE locktype = 'advisory'
          AND classid = hashtext('group-booking-write')
          AND objid = hashtext(${HOTEL})
          AND NOT granted
      `
      if (waiting.length > 0) break
      if (i === 99) throw new Error('団体取り込みがロック待ちになりませんでした')
      await new Promise((resolve) => setTimeout(resolve, 10))
    }
    await prisma.groupBooking.create({
      data: {
        tenantId: TENANT,
        hotelId: HOTEL,
        code: 'GWAIT',
        ...base,
        stayStartDate: new Date(base.stayStartDate),
        stayEndDate: new Date(base.stayEndDate),
      },
    })
    releaseLock()
    const result = await importing
    await holder

    expect(result).toMatchObject({ total: 1, created: 0, updated: 1 })
  })
})
