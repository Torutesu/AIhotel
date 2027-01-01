import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { ApiError, ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import { checkCapturePolicy } from './dgapPolicy.js'
import { applyDgapNights } from './dgapNightly.js'
import { normalizeV20, mappingVersion } from './dgapV20.js'
import type { DgapV20, DgapNight, ImportReservationsInput, ReservationCaptureChunkInput, ReservationCaptureCommitInput } from '../lib/validators.js'
import { lockBookingCurveImport, findReservationRowErrors, findUpsertRowErrors, importReservationsService } from './otbImportService.js'
import { rejectRows } from './imports/importKit.js'
import { overlapsStayRange } from './imports/reservationCurve.js'

const TIMEOUT = 120_000
const iso = (d: Date) => d.toISOString().slice(0, 10)
// PC の outbox の既定保持（14日）に合わせる。確定した観測は予約残高比較が使うので消さない
const STALE_RESERVATION_CAPTURE_DAYS = 14
const STALE_RESERVATION_CAPTURE_BATCH_SIZE = 100

// Serialize captures for this facility, including retries across multiple API replicas.
// The row is only a mutex, so use NO KEY UPDATE and do not block foreign-key checks.
async function lockHotel(tx: Prisma.TransactionClient, hotelId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Hotel" WHERE id = ${hotelId} AND "isActive" = true FOR NO KEY UPDATE`
  if (!rows.length) throw new NotFoundError('ホテル')
}

/** 先の予約がこの件数以上あるときだけ、急減を疑う（開業前・閑散期の小さな施設を止めないため） */
const LARGE_DROP_MIN_RESERVATIONS = 20

/**
 * 先の予約が前回の半分未満に減った全件取得は確定しない。PMS の検索条件の誤りや空の CSV を「予約が無い」と受け取ると、
 * 現在の予約が消え、当日の予約推移・予測・推奨価格まで 0 室を前提に作り直される
 */
async function rejectLargeDrop(tx: Prisma.TransactionClient, scope: { hotelId: string; tenantId: string }, rows: ImportReservationsInput['rows'], from: string, to: string) {
  const before = await tx.reservation.count({ where: { ...scope, cancelledDate: null, checkInDate: { gte: new Date(from), lte: new Date(to) } } })
  const after = rows.filter((r) => !r.cancelledDate && r.checkInDate >= from && r.checkInDate <= to).length
  if (before >= LARGE_DROP_MIN_RESERVATIONS && after * 2 < before) {
    throw new ConflictError(`本日以降の予約が前回の ${before} 件から ${after} 件に減っています。CSV の出力条件を確かめてください。最新値は更新していません（正しい場合は --confirm-large-drop で送り直してください）`)
  }
}

export function countStaleReservationCaptures(now = new Date()) {
  const cutoff = new Date(now.getTime() - STALE_RESERVATION_CAPTURE_DAYS * 86_400_000)
  return prisma.reservationCapture.count({ where: { status: 'STAGING', createdAt: { lt: cutoff } } })
}

/** 途中で止まった予約スナップショットを消す（integration-watch から呼ぶ）。明細本文を載せた chunk は cascade で一緒に消える */
export async function purgeStaleReservationCapturesService(now = new Date()): Promise<{ deleted: number; olderThanDays: number }> {
  const cutoff = new Date(now.getTime() - STALE_RESERVATION_CAPTURE_DAYS * 86_400_000)
  let deleted = 0
  for (;;) {
    const rows = await prisma.reservationCapture.findMany({
      where: { status: 'STAGING', createdAt: { lt: cutoff } },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
      take: STALE_RESERVATION_CAPTURE_BATCH_SIZE,
    })
    if (rows.length === 0) break
    const result = await prisma.reservationCapture.deleteMany({
      where: { status: 'STAGING', id: { in: rows.map((row) => row.id) } },
    })
    deleted += result.count
  }
  return { deleted, olderThanDays: STALE_RESERVATION_CAPTURE_DAYS }
}

export async function stageReservationCapture(input: ReservationCaptureChunkInput) {
  if (Date.parse(input.capturedAt) > Date.now() + 300_000) throw new ApiError(400, '取得日時が未来です')

  return prisma.$transaction(async (tx) => {
    await lockHotel(tx, input.hotelId)
    const hotel = await tx.hotel.findUniqueOrThrow({ where: { id: input.hotelId }, select: { tenantId: true } })
    const format = input.format ?? 'FULL'
    const normalized = input.format === 'DGAP_V20' ? normalizeV20(hotel.tenantId,input.hotelId,input.rows) : input.rows
    checkCapturePolicy(hotel.tenantId, input.hotelId, format, normalized)
    const digest = createHash('sha256').update(JSON.stringify(input.rows)).digest('hex')
    const hash = input.format === 'DGAP_V20' ? mappingVersion(hotel.tenantId,input.hotelId) + ':' + digest : digest
    const key = { hotelId: input.hotelId, runId: input.runId }
    const capture = await tx.reservationCapture.upsert({
      where: { hotelId_runId: key },
      update: {},
      create: { ...key, format, tenantId: hotel.tenantId, capturedAt: new Date(input.capturedAt), stayFrom: new Date(input.stayFrom), stayTo: new Date(input.stayTo), expectedChunks: input.expectedChunks },
    })
    if (capture.format !== format || capture.capturedAt.toISOString() !== new Date(input.capturedAt).toISOString() || iso(capture.stayFrom) !== input.stayFrom || iso(capture.stayTo) !== input.stayTo || capture.expectedChunks !== input.expectedChunks) {
      throw new ConflictError('同じ実行IDで取得条件を変更できません')
    }
    const existing = await tx.reservationCaptureChunk.findUnique({ where: { captureId_index: { captureId: capture.id, index: input.chunkIndex } } })
    if (existing) {
      if (existing.hash !== hash) throw new ConflictError('同じ実行ID・分割番号で内容を変更できません')
      return { runId: input.runId, status: capture.status, duplicate: true }
    }
    if (capture.status !== 'STAGING') throw new ConflictError('確定済みの取得履歴は変更できません')
    await tx.reservationCaptureChunk.create({ data: { tenantId: hotel.tenantId, captureId: capture.id, index: input.chunkIndex, hash, rows: input.rows as Prisma.InputJsonValue } })
    return { runId: input.runId, status: 'STAGING', duplicate: false }
  }, { timeout: TIMEOUT })
}

export async function commitReservationCapture(input: ReservationCaptureCommitInput) {
  return prisma.$transaction(async (tx) => {
    await lockHotel(tx, input.hotelId)
    const capture = await tx.reservationCapture.findUnique({ where: { hotelId_runId: { hotelId: input.hotelId, runId: input.runId } }, include: { chunks: { orderBy: { index: 'asc' } } } })
    if (!capture) throw new NotFoundError('取得履歴')
    if (capture.format !== (input.format ?? 'FULL')) throw new ConflictError('取込形式が分割データと一致しません')
    if (capture.status !== 'STAGING' && (capture.format === 'DGAP_V12' || capture.format === 'DGAP_V20') && capture.chunks.reduce((n, c) => n + (c.rows as unknown[]).length, 0) !== input.expectedRows) throw new ConflictError('確定済みの行数と一致しません')
    if (capture.status !== 'STAGING') return { runId: capture.runId, status: capture.status, duplicate: true, recomputeStatus: capture.recomputeStatus }
    if (capture.chunks.length !== capture.expectedChunks || capture.chunks.some((c, i) => c.index !== i)) throw new ConflictError('分割データがそろっていません。最新値は更新していません')
    let payload = capture.chunks.flatMap(c => c.rows as unknown[])
    if (payload.length !== input.expectedRows) throw new ConflictError('取得件数と受信件数が一致しません。最新値は更新していません')
    const scope = { hotelId: input.hotelId, tenantId: capture.tenantId }
    if (capture.format === 'DGAP_V20') {
      const version = mappingVersion(scope.tenantId, scope.hotelId)
      if (capture.chunks.some(c => !c.hash.startsWith(version + ':'))) {
        throw new ConflictError('分割受信後に経路対応表が変わりました。再取得してください')
      }
      payload = normalizeV20(scope.tenantId, scope.hotelId, payload as DgapV20[])
    }
    checkCapturePolicy(scope.tenantId, scope.hotelId, capture.format, payload)
    const last = await tx.reservationCapture.findFirst({ where: { ...scope, status: 'APPLIED' }, orderBy: { capturedAt: 'desc' } })
    if (last && last.format !== capture.format && !(last.format === 'DGAP_V12' && capture.format === 'DGAP_V20')) throw new ConflictError('全件取込と日別差分の併用はできません')
    if (capture.format === 'DGAP_V12' || capture.format === 'DGAP_V20') {
      if (last && last.capturedAt >= capture.capturedAt) throw new ConflictError('最新取得以前の差分です。取込順序を確認してください')
      await lockBookingCurveImport(tx, capture.hotelId)
      if (!last && await tx.reservation.findFirst({ where: scope, select: { id: true } })) throw new ConflictError('既存予約の移行照合が必要です')
      const counts = await applyDgapNights(tx, capture, payload as DgapNight[])
      await tx.reservationCapture.update({ where: { id: capture.id }, data: { status: 'APPLIED', committedAt: new Date() } })
      return { runId: capture.runId, status: 'APPLIED', duplicate: false, recomputeStatus: 'PENDING', ...counts }
    }
    const rows = payload as ImportReservationsInput['rows']
    const stayFrom = iso(capture.stayFrom), stayTo = iso(capture.stayTo)
    if (rows.some((r) => !overlapsStayRange(r, stayFrom, stayTo))) throw new ApiError(400, '対象期間外の予約が含まれています')
    const hotel = await tx.hotel.findUniqueOrThrow({ where: { id: input.hotelId }, select: { totalRooms: true } })
    const capturedDate = new Date(capture.capturedAt.getTime() + 9 * 3600_000).toISOString().slice(0, 10)
    rejectRows([...findReservationRowErrors(rows, hotel.totalRooms, capturedDate), ...findUpsertRowErrors(rows)])
    const roomTypes = await tx.roomType.findMany({ where: { hotelId: input.hotelId, tenantId: capture.tenantId }, select: { code: true } })
    const knownCodes = new Set(roomTypes.map((r) => r.code.toUpperCase()))
    if (rows.some((r) => r.roomTypeCode && !knownCodes.has(r.roomTypeCode.toUpperCase()))) throw new ApiError(400, '施設の部屋タイプマスタに無いコードです。対応表を確認してください')
    const codes = rows.map((r) => r.reservationCode)
    if (codes.some((c) => !c) || new Set(codes).size !== codes.length) throw new ApiError(400, '全予約に重複しないPMS内部予約番号が必要です')
    // A delayed older capture is retained as history, but cannot roll back the current facility state.
    const newer = await tx.reservationCapture.findFirst({ where: { hotelId: input.hotelId, status: 'APPLIED', capturedAt: { gte: capture.capturedAt } } })
    if (newer) {
      await tx.reservationCapture.update({ where: { id: capture.id }, data: { status: 'ARCHIVED', committedAt: new Date(), recomputeStatus: 'SKIPPED' } })
      return { runId: capture.runId, status: 'ARCHIVED', duplicate: false, recomputeStatus: 'SKIPPED' }
    }
    if (last && !input.confirmLargeDrop) await rejectLargeDrop(tx, scope, rows, capturedDate > stayFrom ? capturedDate : stayFrom, stayTo)
    // All chunks validate and update the live rows in ONE transaction, including zero-reservation days.
    await importReservationsService({ hotelId: input.hotelId, mode: 'replace', stayFrom, stayTo, rows }, { transaction: tx, capturedAt: capture.capturedAt })
    await tx.reservationCapture.update({ where: { id: capture.id }, data: { status: 'APPLIED', committedAt: new Date() } })
    return { runId: capture.runId, status: 'APPLIED', duplicate: false, recomputeStatus: 'PENDING' }
  }, { timeout: TIMEOUT })
}
