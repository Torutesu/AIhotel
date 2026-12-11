import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { ApiError, ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import type { SiteControllerCaptureInput } from '../lib/validators.js'

export async function importSiteControllerCapture(input: SiteControllerCaptureInput) {
  if (Date.parse(input.capturedAt) > Date.now() + 300000) throw new ApiError(400, '取得日時が未来です')
  const length = Math.round((Date.parse(input.stayTo) - Date.parse(input.stayFrom)) / 86400000) + 1
  const dates = new Set(input.rows.map((r) => r.date))
  if (input.rows.length !== length || dates.size !== length || input.rows.some((r) => r.date < input.stayFrom || r.date > input.stayTo)) {
    throw new ApiError(400, '対象期間の全日を重複なく送ってください。未設定のランクはnullで指定してください')
  }
  const hash = createHash('sha256').update(JSON.stringify({ ...input, rows: [...input.rows].sort((a, b) => a.date.localeCompare(b.date)) })).digest('hex')
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Hotel" WHERE id = ${input.hotelId} FOR UPDATE`
    const hotel = await tx.hotel.findFirst({ where: { id: input.hotelId, isActive: true }, select: { tenantId: true } })
    if (!hotel) throw new NotFoundError('ホテル')
    if (input.roomTypeCode && !await tx.roomType.findFirst({ where: { hotelId: input.hotelId, tenantId: hotel.tenantId, code: input.roomTypeCode, isActive: true } })) throw new ApiError(400, 'この施設の部屋タイプではありません')
    const where = { hotelId_runId: { hotelId: input.hotelId, runId: input.runId } }
    const existing = await tx.siteControllerCapture.findUnique({ where, select: { id: true, createdAt: true, hash: true } })
    if (existing) {
      if (existing.hash !== hash) throw new ConflictError('同じ実行IDで取得内容を変更できません')
      return { runId: input.runId, receiptId: existing.id, receivedAt: existing.createdAt, duplicate: true, rows: input.rows.length }
    }
    // A second run must not silently override conflicting ranks at the same observation time.
    const simultaneous = await tx.siteControllerCapture.findMany({
      where: { hotelId: input.hotelId, tenantId: hotel.tenantId, source: input.source,
        rateGroupCode: input.rateGroupCode, roomTypeCode: input.roomTypeCode, capturedAt: new Date(input.capturedAt),
        stayFrom: { lte: new Date(input.stayTo) }, stayTo: { gte: new Date(input.stayFrom) } },
      select: { rows: true },
    })
    const ranks = new Map(input.rows.map(row => [row.date, row.rankCode]))
    for (const previous of simultaneous) {
      for (const row of previous.rows as unknown as SiteControllerCaptureInput['rows']) {
        if (ranks.has(row.date) && ranks.get(row.date) !== row.rankCode) {
          throw new ConflictError('同じ取得日時で料金ランクが異なります。画面を再取得してください')
        }
      }
    }
    const saved = await tx.siteControllerCapture.create({ select: { id: true, createdAt: true }, data: { hotelId: input.hotelId, tenantId: hotel.tenantId, runId: input.runId, source: input.source,
      capturedAt: new Date(input.capturedAt), rateGroupCode: input.rateGroupCode, roomTypeCode: input.roomTypeCode,
      stayFrom: new Date(input.stayFrom), stayTo: new Date(input.stayTo), hash, rows: input.rows as Prisma.InputJsonValue } })
    return { runId: input.runId, receiptId: saved.id, receivedAt: saved.createdAt, duplicate: false, rows: input.rows.length }
  })
}

export interface SiteControllerDay {
  receiptId: string
  receivedAt: string
  rankCode: string | null
  capturedAt: string
  rateGroupCode: string
  stale: boolean
  price1P: number | null
}

/** Exact facility + configured rate group + selected room type. Never fall back to another group's values. */
export async function loadSiteControllerDays(hotelId: string, from: Date, to: Date, roomTypeCode = '') {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true }, select: { tenantId: true, scRateGroupCode: true } })
  const days = new Map<string, SiteControllerDay>()
  if (!hotel?.scRateGroupCode) return days
  const captures = await prisma.siteControllerCapture.findMany({
    where: { hotelId, tenantId: hotel.tenantId, source: 'TL_LINCOLN', rateGroupCode: hotel.scRateGroupCode, roomTypeCode, stayFrom: { lte: to }, stayTo: { gte: from } },
    orderBy: [{ capturedAt: 'desc' }, { id: 'desc' }],
  })
  const first = from.toISOString().slice(0, 10), last = to.toISOString().slice(0, 10)
  for (const capture of captures) for (const row of capture.rows as unknown as SiteControllerCaptureInput['rows']) {
    if (row.date < first || row.date > last || days.has(row.date)) continue
    days.set(row.date, { receiptId: capture.id, receivedAt: capture.createdAt.toISOString(), rankCode: row.rankCode, capturedAt: capture.capturedAt.toISOString(), rateGroupCode: capture.rateGroupCode,
      stale: Date.now() - capture.capturedAt.getTime() > 30 * 3600000, price1P: row.price1P ?? null })
  }
  return days
}
