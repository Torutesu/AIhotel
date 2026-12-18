import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { MAX_RESERVATION_IMPORT_BATCH_ROWS, type ImportReservationsWithBatchInput } from '../lib/validators.js'
import { BadRequestError } from '../middlewares/errorHandler.js'
import { importReservationsService } from './otbImportService.js'
import { IMPORT_TX_TIMEOUT_MS, loadImportHotel, toDate } from './imports/importKit.js'

// 分割して送った予約明細を、全部そろってから1回の論理取り込みとして扱う（transactional import — P0-5）。
// chunk ごとにコミットすると、満室の泊同士の予約移動や、取得範囲全体の推移の作り直しを正しく検証できない。
// ここでは chunk の本文をいったん DB に置き、最後の chunk で行を結合して、既存の1トランザクションの取り込みに渡す。

const KIND = 'reservations'
// PC の outbox の既定保持（14日）に合わせる。それより前に消すと、回線復帰後の再送が未完のままになる
const STALE_BATCH_DAYS = 14
// batch の行のロック・chunk の確定・予約の取り込みを同じ transaction に乗せ、完了記録だけ残る状態を作らない
const BATCH_TX_TIMEOUT_MS = IMPORT_TX_TIMEOUT_MS + 10_000

type BatchInput = NonNullable<ImportReservationsWithBatchInput['batch']>
type ImportResult = Awaited<ReturnType<typeof importReservationsService>>

export type ReservationBatchImportResult =
  | {
      status: 'PENDING'
      tenantId: string
      batch: { id: string; chunkIndex: number; chunkCount: number }
      receivedChunks: number
    }
  | (ImportResult & {
      status: 'COMPLETED'
      batch: { id: string; chunkCount: number } | null
      deduplicated: boolean
    })

function normalizedMode(mode: ImportReservationsWithBatchInput['mode']): string {
  return mode ?? 'replace'
}

function batchMismatch(): BadRequestError {
  return new BadRequestError('分割取り込みの情報が、最初に受け取った分と違います。同じIDでは同じ範囲・方式・分割数で送ってください')
}

/** JSONB に保存した chunk と再送された本文が同じか（オブジェクトのキー順は問わない） */
function sameJson(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b)
      && a.length === b.length
      && a.every((value, index) => sameJson(value, b[index]))
  }
  if (a && b && typeof a === 'object' && typeof b === 'object') {
    const av = a as Record<string, unknown>
    const bv = b as Record<string, unknown>
    const keys = Object.keys(av)
    return keys.length === Object.keys(bv).length && keys.every((key) => key in bv && sameJson(av[key], bv[key]))
  }
  return false
}

function assertBatchMeta(
  batch: { chunkCount: number; mode: string; dryRun: boolean; stayFrom: Date; stayTo: Date },
  input: ImportReservationsWithBatchInput,
  batchInput: BatchInput
): void {
  if (
    batch.chunkCount !== batchInput.chunkCount
    || batch.mode !== normalizedMode(input.mode)
    || batch.dryRun !== Boolean(input.dryRun)
    || batch.stayFrom.toISOString().slice(0, 10) !== batchInput.stayFrom
    || batch.stayTo.toISOString().slice(0, 10) !== batchInput.stayTo
  ) throw batchMismatch()
}

function assertStoredPayloads(payloads: ImportReservationsWithBatchInput[], batchInput: BatchInput, input: ImportReservationsWithBatchInput): void {
  const mode = normalizedMode(input.mode)
  const dryRun = Boolean(input.dryRun)
  for (const payload of payloads) {
    if (
      payload.batch?.id !== batchInput.id
      || payload.batch.chunkIndex >= batchInput.chunkCount
      || payload.batch.chunkCount !== batchInput.chunkCount
      || payload.batch.stayFrom !== batchInput.stayFrom
      || payload.batch.stayTo !== batchInput.stayTo
      || normalizedMode(payload.mode) !== mode
      || Boolean(payload.dryRun) !== dryRun
    ) throw batchMismatch()
  }
}

function mergeRows(payloads: ImportReservationsWithBatchInput[]): ImportReservationsWithBatchInput['rows'] {
  return payloads.flatMap((payload) => payload.rows)
}

/** 途中で止まった分割取り込みを消す（integration-watch から呼ぶ）。完了済みは明細本文を持たないので残す */
export async function purgeStaleReservationImportBatchesService(now = new Date()): Promise<{ deleted: number; olderThanDays: number }> {
  const result = await prisma.integrationImportBatch.deleteMany({
    where: {
      kind: KIND,
      status: 'RECEIVING',
      createdAt: { lt: new Date(now.getTime() - STALE_BATCH_DAYS * 86_400_000) },
    },
  })
  return { deleted: result.count, olderThanDays: STALE_BATCH_DAYS }
}

/**
 * 予約明細の取り込み。batch が無ければ従来どおり即時に処理し、
 * batch があれば全部そろうまで本文を保持して、最後に1回の論理取り込みとして処理する
 */
export async function importReservationsBatchService(input: ImportReservationsWithBatchInput): Promise<ReservationBatchImportResult> {
  const batchInput = input.batch
  if (!batchInput) {
    return { ...(await importReservationsService(input)), status: 'COMPLETED', batch: null, deduplicated: false }
  }

  const hotel = await loadImportHotel(input.hotelId)
  // 途中で止まった分割取り込みが明細を残し続けないように、同じホテルの古い未完の分だけを消す
  await prisma.integrationImportBatch.deleteMany({
    where: {
      tenantId: hotel.tenantId,
      hotelId: hotel.id,
      kind: KIND,
      status: 'RECEIVING',
      createdAt: { lt: new Date(Date.now() - STALE_BATCH_DAYS * 86_400_000) },
    },
  })

  return prisma.$transaction(async (tx) => {
    const batch = await tx.integrationImportBatch.upsert({
      where: {
        tenantId_hotelId_kind_batchKey: {
          tenantId: hotel.tenantId,
          hotelId: hotel.id,
          kind: KIND,
          batchKey: batchInput.id,
        },
      },
      update: {},
      create: {
        tenantId: hotel.tenantId,
        hotelId: hotel.id,
        kind: KIND,
        batchKey: batchInput.id,
        mode: normalizedMode(input.mode),
        dryRun: Boolean(input.dryRun),
        chunkCount: batchInput.chunkCount,
        stayFrom: toDate(batchInput.stayFrom),
        stayTo: toDate(batchInput.stayTo),
      },
    })

    // 同じ batch の最後の chunk が同時に来ても、予約の削除・作成が2重に走らないよう batch 行をロックする
    const lockedRows = await tx.$queryRaw<Array<{ id: string; status: string; result: Prisma.JsonValue }>>`
      SELECT "id", "status", "result"
      FROM "IntegrationImportBatch"
      WHERE "id" = ${batch.id} AND "tenantId" = ${hotel.tenantId} AND "hotelId" = ${hotel.id}
      FOR UPDATE
    `
    const locked = lockedRows[0]
    if (!locked) throw batchMismatch()

    // 完了済みでも先に照合する。同じIDで別の範囲・方式を送ったときに、
    // 保存済みの結果を新しい入力へ適用したように見せない
    assertBatchMeta(batch, input, batchInput)

    if (locked.status === 'COMPLETED') {
      if (!locked.result || typeof locked.result !== 'object') throw new BadRequestError('完了した分割取り込みの結果を読めません')
      return {
        ...(locked.result as unknown as ImportResult),
        status: 'COMPLETED',
        batch: { id: batchInput.id, chunkCount: batchInput.chunkCount },
        deduplicated: true,
      }
    }

    const payload = input as unknown as Prisma.InputJsonValue
    const existingChunk = await tx.integrationImportChunk.findUnique({
      where: { batchId_chunkIndex: { batchId: batch.id, chunkIndex: batchInput.chunkIndex }, tenantId: hotel.tenantId },
      select: { rowCount: true, payload: true },
    })
    if (existingChunk && !sameJson(existingChunk.payload, payload)) {
      throw new BadRequestError('同じ分割取り込みID・番号では同じ内容を送ってください。直すときは別のIDで送ってください')
    }
    const storedRows = await tx.integrationImportChunk.aggregate({
      where: { batchId: batch.id, tenantId: hotel.tenantId },
      _sum: { rowCount: true },
    })
    const totalRows = (storedRows._sum.rowCount ?? 0) - (existingChunk?.rowCount ?? 0) + input.rows.length
    if (totalRows > MAX_RESERVATION_IMPORT_BATCH_ROWS) {
      throw new BadRequestError(`分割前の予約明細は${MAX_RESERVATION_IMPORT_BATCH_ROWS}行までです`)
    }

    await tx.integrationImportChunk.upsert({
      where: { batchId_chunkIndex: { batchId: batch.id, chunkIndex: batchInput.chunkIndex }, tenantId: hotel.tenantId },
      update: { payload, rowCount: input.rows.length },
      create: {
        tenantId: hotel.tenantId,
        batchId: batch.id,
        chunkIndex: batchInput.chunkIndex,
        rowCount: input.rows.length,
        payload,
      },
    })

    const receivedChunks = await tx.integrationImportChunk.count({ where: { batchId: batch.id, tenantId: hotel.tenantId } })
    if (receivedChunks < batchInput.chunkCount) {
      return {
        status: 'PENDING',
        tenantId: hotel.tenantId,
        batch: { id: batchInput.id, chunkIndex: batchInput.chunkIndex, chunkCount: batchInput.chunkCount },
        receivedChunks,
      }
    }

    const stored = await tx.integrationImportChunk.findMany({
      where: { batchId: batch.id, tenantId: hotel.tenantId },
      orderBy: { chunkIndex: 'asc' },
      select: { chunkIndex: true, payload: true },
    })
    if (stored.length !== batchInput.chunkCount || stored.some((chunk, index) => chunk.chunkIndex !== index)) {
      throw new BadRequestError('分割取り込みの番号がそろっていません。最初から送り直してください')
    }

    const payloads = stored.map((chunk) => chunk.payload as unknown as ImportReservationsWithBatchInput)
    assertStoredPayloads(payloads, batchInput, input)
    const mergedRows = mergeRows(payloads)

    const result = await importReservationsService({
      hotelId: input.hotelId,
      dryRun: input.dryRun,
      mode: input.mode,
      stayFrom: batchInput.stayFrom,
      stayTo: batchInput.stayTo,
      rows: mergedRows,
    }, { transaction: tx })

    await tx.integrationImportChunk.deleteMany({ where: { batchId: batch.id, tenantId: hotel.tenantId } })
    await tx.integrationImportBatch.update({
      where: { id: batch.id, tenantId: hotel.tenantId, hotelId: hotel.id },
      data: {
        status: 'COMPLETED',
        result: result as unknown as Prisma.InputJsonValue,
        completedAt: new Date(),
      },
    })

    return {
      ...result,
      status: 'COMPLETED',
      batch: { id: batchInput.id, chunkCount: batchInput.chunkCount },
      deduplicated: false,
    }
  }, { timeout: BATCH_TX_TIMEOUT_MS })
}
