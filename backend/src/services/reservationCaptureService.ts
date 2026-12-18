import { createHash } from 'node:crypto'
import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { ApiError, ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import type { ReservationCaptureChunkInput, ReservationCaptureCommitInput } from '../lib/validators.js'
import { findReservationRowErrors, findUpsertRowErrors, importReservationsService } from './otbImportService.js'
import { rejectRows } from './imports/importKit.js'
import { overlapsStayRange } from './imports/reservationCurve.js'

const TIMEOUT = 120_000
const iso = (d: Date) => d.toISOString().slice(0, 10)

// Serialize captures for this facility, including retries across multiple API replicas.
async function lockHotel(tx: Prisma.TransactionClient, hotelId: string) {
  const rows = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM "Hotel" WHERE id = ${hotelId} AND "isActive" = true FOR UPDATE`
  if (!rows.length) throw new NotFoundError('ホテル')
}

export async function stageReservationCapture(input: ReservationCaptureChunkInput) {
  if (Date.parse(input.capturedAt) > Date.now() + 300_000) throw new ApiError(400, '取得日時が未来です')
  const hash = createHash('sha256').update(JSON.stringify(input.rows)).digest('hex')
  return prisma.$transaction(async (tx) => {
    await lockHotel(tx, input.hotelId)
    const hotel = await tx.hotel.findUniqueOrThrow({ where: { id: input.hotelId }, select: { tenantId: true } })
    const key = { hotelId: input.hotelId, runId: input.runId }
    const capture = await tx.reservationCapture.upsert({
      where: { hotelId_runId: key },
      update: {},
      create: { ...key, tenantId: hotel.tenantId, capturedAt: new Date(input.capturedAt), stayFrom: new Date(input.stayFrom), stayTo: new Date(input.stayTo), expectedChunks: input.expectedChunks },
    })
    if (capture.capturedAt.toISOString() !== new Date(input.capturedAt).toISOString() || iso(capture.stayFrom) !== input.stayFrom || iso(capture.stayTo) !== input.stayTo || capture.expectedChunks !== input.expectedChunks) {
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
    if (capture.status !== 'STAGING') return { runId: capture.runId, status: capture.status, duplicate: true, recomputeStatus: capture.recomputeStatus }
    if (capture.chunks.length !== capture.expectedChunks || capture.chunks.some((c, i) => c.index !== i)) throw new ConflictError('分割データがそろっていません。最新値は更新していません')
    const rows = capture.chunks.flatMap((c) => c.rows as unknown as ReservationCaptureChunkInput['rows'])
    if (rows.length !== input.expectedRows) throw new ConflictError('取得件数と受信件数が一致しません。最新値は更新していません')
    const stayFrom = iso(capture.stayFrom), stayTo = iso(capture.stayTo)
    if (rows.some((r) => !overlapsStayRange(r, stayFrom, stayTo))) throw new ApiError(400, '対象期間外の予約が含まれています')
    const hotel = await tx.hotel.findUniqueOrThrow({ where: { id: input.hotelId }, select: { totalRooms: true } })
    const capturedDate = new Date(capture.capturedAt.getTime() + 9 * 3600_000).toISOString().slice(0, 10)
    rejectRows([...findReservationRowErrors(rows, hotel.totalRooms, capturedDate), ...findUpsertRowErrors(rows)])
    const roomTypes = await tx.roomType.findMany({ where: { hotelId: input.hotelId, tenantId: capture.tenantId, isActive: true }, select: { code: true } })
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
    // All chunks validate and update the live rows in ONE transaction, including zero-reservation days.
    await importReservationsService({ hotelId: input.hotelId, mode: 'replace', stayFrom, stayTo, rows }, { transaction: tx, capturedAt: capture.capturedAt })
    await tx.reservationCapture.update({ where: { id: capture.id }, data: { status: 'APPLIED', committedAt: new Date() } })
    return { runId: capture.runId, status: 'APPLIED', duplicate: false, recomputeStatus: 'PENDING' }
  }, { timeout: TIMEOUT })
}
