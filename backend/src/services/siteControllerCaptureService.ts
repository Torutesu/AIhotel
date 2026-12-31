import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { config } from '../lib/config.js'
import { prisma } from '../lib/prisma.js'
import { ApiError, ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import type { SiteControllerCaptureInput } from '../lib/validators.js'
import { lockIntegrationAlertWrite } from './integrationRunService.js'

export async function importSiteControllerCapture(input: SiteControllerCaptureInput) {
  if (Date.parse(input.capturedAt) > Date.now() + 300000) throw new ApiError(400, '取得日時が未来です')
  const length = Math.round((Date.parse(input.stayTo) - Date.parse(input.stayFrom)) / 86400000) + 1
  const dates = new Set(input.rows.map((r) => r.date))
  if (input.rows.length !== length || dates.size !== length || input.rows.some((r) => r.date < input.stayFrom || r.date > input.stayTo)) {
    throw new ApiError(400, '対象期間の全日を重複なく送ってください。未設定のランクはnullで指定してください')
  }
  const binding = config.TL_OBSERVATION_BINDINGS.find(b => b.hotelId === input.hotelId)
  if (binding) {
    // Mirror pc-agent observationId exactly. A configuration checksum, not an authentication mechanism.
    const lines = input.rows.map(row => [row.date, row.rankCode].join(','))
    const expected = createHash('sha256').update(JSON.stringify([
      'TL-v1', binding.apiBaseUrl, binding.hotelId, binding.facilityId, binding.facilityName,
      binding.netGroup, [...binding.plans].sort(), binding.rateGroupCode, binding.roomTypeCode, input.capturedAt, lines,
    ])).digest('hex')
    if (input.rateGroupCode !== binding.rateGroupCode || input.roomTypeCode !== binding.roomTypeCode ||
        input.runId !== expected || input.rows.some(row => !row.rankCode || !/^[A-Z]{1,2}$/.test(row.rankCode) ||
          row.price1P != null || row.price2P != null || row.price3P != null)) {
      throw new ApiError(403, 'TLの施設・料金グループ・対象プラン・取得内容の照合に失敗しました')
    }
  }
  // Dry-run uses complete=false so pre-upgrade servers reject it. Compare with the eventual committed payload.
  const canonical = { ...input, dryRun: undefined, complete: true }
  const hash = createHash('sha256').update(JSON.stringify({ ...canonical, rows: [...input.rows].sort((a, b) => a.date.localeCompare(b.date)) })).digest('hex')
  return prisma.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Hotel" WHERE id = ${input.hotelId} FOR NO KEY UPDATE`
    // 監視が古い鮮度でアラートを開かないよう、確定と判定を同じ鍵で直列化する
    await lockIntegrationAlertWrite(tx, input.hotelId)
    const hotel = await tx.hotel.findFirst({ where: { id: input.hotelId, isActive: true }, select: { tenantId: true, scRateGroupCode: true, name: true } })
    if (!hotel) throw new NotFoundError('ホテル')
    if (binding && (hotel.tenantId !== binding.tenantId || hotel.name !== binding.facilityName || hotel.scRateGroupCode !== binding.rateGroupCode)) {
      throw new ApiError(403, 'TLの施設マスタと連携設定が一致しません')
    }
    if (input.roomTypeCode && !await tx.roomType.findFirst({ where: { hotelId: input.hotelId, tenantId: hotel.tenantId, code: input.roomTypeCode, isActive: true } })) throw new ApiError(400, 'この施設の部屋タイプではありません')
    const where = { hotelId_runId: { hotelId: input.hotelId, runId: input.runId } }
    const existing = await tx.siteControllerCapture.findUnique({ where, select: { id: true, createdAt: true, hash: true } })
    if (existing) {
      if (existing.hash !== hash) throw new ConflictError('同じ実行IDで取得内容を変更できません')
      if (input.dryRun) return { dryRun: true, runId: input.runId, duplicate: true, rows: input.rows.length }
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
    if (input.dryRun) return { dryRun: true, runId: input.runId, duplicate: false, rows: input.rows.length }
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
  // 施設全体の表示には指定した基準客室だけを使い、別の客室に転用しない。
  const binding = config.TL_OBSERVATION_BINDINGS.find(b => b.hotelId === hotelId)
  if (binding) {
    if (binding.tenantId !== hotel.tenantId || binding.rateGroupCode !== hotel.scRateGroupCode ||
        (roomTypeCode && roomTypeCode !== binding.roomTypeCode)) return days
    roomTypeCode = binding.roomTypeCode
  }
  // Only read the most recent observation for each requested date. Historic
  // payloads remain available for audit without fetching every past JSON array.
  // JS の Date を raw SQL の date に直接 cast すると、DB のタイムゾーンが UTC 以外のとき前の日にずれる。
  // 宿泊日は UTC の日付なので、日付だけの文字列にしてから期間を作る
  const fromDate = from.toISOString().slice(0, 10)
  const toDate = to.toISOString().slice(0, 10)
  const captures = await prisma.$queryRaw<Array<{
    id: string; createdAt: Date; capturedAt: Date; rateGroupCode: string
    day: Date; observed: { rankCode: string | null; price1P?: number | null }
  }>>`
    SELECT d.day::date AS day, latest.*
    FROM generate_series(${fromDate}::date::timestamp, ${toDate}::date::timestamp, interval '1 day') AS d(day)
    CROSS JOIN LATERAL (
      SELECT c.id, c."createdAt", c."capturedAt", c."rateGroupCode", (SELECT item FROM jsonb_array_elements(c.rows) item
          WHERE item->>'date' = to_char(d.day, 'YYYY-MM-DD') LIMIT 1) AS observed
      FROM "SiteControllerCapture" c
      WHERE c."hotelId" = ${hotelId} AND c."tenantId" = ${hotel.tenantId}
        AND c.source = 'TL_LINCOLN' AND c."rateGroupCode" = ${hotel.scRateGroupCode}
        AND c."roomTypeCode" = ${roomTypeCode} AND d.day::date BETWEEN c."stayFrom" AND c."stayTo"
      ORDER BY c."capturedAt" DESC, c.id DESC LIMIT 1
    ) latest`
  const now = Date.now()
  for (const capture of captures) {
    const row = capture.observed
    if (!row) continue
    days.set(capture.day.toISOString().slice(0, 10), {
      receiptId: capture.id, receivedAt: capture.createdAt.toISOString(),
      rankCode: row.rankCode, capturedAt: capture.capturedAt.toISOString(), rateGroupCode: capture.rateGroupCode,
      stale: now - capture.capturedAt.getTime() > config.INTEGRATION_STALE_HOURS * 3600000, price1P: row.price1P ?? null,
    })
  }
  return days
}
