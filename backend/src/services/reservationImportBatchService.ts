import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { MAX_RESERVATION_IMPORT_BATCH_ROWS, type IntegrationImportReservationsInput } from '../lib/validators.js'
import { BadRequestError } from '../middlewares/errorHandler.js'
import { importReservationsService } from './otbImportService.js'
import { IMPORT_TX_TIMEOUT_MS, loadImportHotel, toDate } from './imports/importKit.js'

// 分割して送った予約明細を、全部そろってから1回の論理取り込みとして扱う（transactional import — P0-5）。
// chunk ごとにコミットすると、満室の泊同士の予約移動や、範囲の境をまたぐ明細の重複で正しく検証できない。
// ここでは chunk の本文をいったん DB に置き、最後の chunk で行を結合して、既存の1トランザクションの取り込みに渡す。

const KIND = 'reservations'
// PC の outbox の既定保持（14日）に合わせる。それより前に消すと、回線復帰後の再送が未完のままになる
const STALE_BATCH_DAYS = 14
// 外側の transaction は batch の行をロックしたまま、既存の取り込み transaction の終わりを待つ
const BATCH_TX_TIMEOUT_MS = IMPORT_TX_TIMEOUT_MS + 10_000

type BatchInput = NonNullable<IntegrationImportReservationsInput['batch']>
type ImportResult = Awaited<ReturnType<typeof importReservationsService>>

export type ReservationIntegrationImportResult =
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

/** 行の項目順に左右されない重複の印。範囲の境をまたぐ明細は両方の chunk に入るため、まったく同じ行は1回だけにする */
function stableRowKey(row: IntegrationImportReservationsInput['rows'][number]): string {
  const record = row as Record<string, unknown>
  return JSON.stringify(Object.keys(record).sort().map((key) => [key, record[key]]))
}

function normalizedMode(mode: IntegrationImportReservationsInput['mode']): string {
  return mode ?? 'replace'
}

function batchMismatch(): BadRequestError {
  return new BadRequestError('分割取り込みの情報が、最初に受け取った分と違います。同じIDでは同じ範囲・方式・分割数で送ってください')
}

function assertBatchMeta(
  batch: { chunkCount: number; mode: string; dryRun: boolean; stayFrom: Date; stayTo: Date },
  input: IntegrationImportReservationsInput,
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

function assertStoredPayloads(payloads: IntegrationImportReservationsInput[], batchInput: BatchInput, input: IntegrationImportReservationsInput): void {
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

function mergeRows(payloads: IntegrationImportReservationsInput[]): IntegrationImportReservationsInput['rows'] {
  const rows: IntegrationImportReservationsInput['rows'] = []
  const seen = new Set<string>()
  for (const payload of payloads) {
    for (const row of payload.rows) {
      const key = stableRowKey(row)
      if (seen.has(key)) continue
      seen.add(key)
      rows.push(row)
    }
  }
  return rows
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
 * 連携キー経由の予約明細の取り込み。batch が無ければ従来どおり即時に処理し、
 * batch があれば全部そろうまで本文を保持して、最後に1回の論理取り込みとして処理する
 */
export async function importReservationsIntegrationService(input: IntegrationImportReservationsInput): Promise<ReservationIntegrationImportResult> {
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
      WHERE "id" = ${batch.id}
      FOR UPDATE
    `
    const locked = lockedRows[0]
    if (!locked) throw batchMismatch()

    if (locked.status === 'COMPLETED') {
      if (!locked.result || typeof locked.result !== 'object') throw new BadRequestError('完了した分割取り込みの結果を読めません')
      return {
        ...(locked.result as unknown as ImportResult),
        status: 'COMPLETED',
        batch: { id: batchInput.id, chunkCount: batchInput.chunkCount },
        deduplicated: true,
      }
    }

    assertBatchMeta(batch, input, batchInput)

    const existingChunk = await tx.integrationImportChunk.findUnique({
      where: { batchId_chunkIndex: { batchId: batch.id, chunkIndex: batchInput.chunkIndex } },
      select: { rowCount: true },
    })
    const storedRows = await tx.integrationImportChunk.aggregate({
      where: { batchId: batch.id },
      _sum: { rowCount: true },
    })
    const totalRows = (storedRows._sum.rowCount ?? 0) - (existingChunk?.rowCount ?? 0) + input.rows.length
    if (totalRows > MAX_RESERVATION_IMPORT_BATCH_ROWS) {
      throw new BadRequestError(`分割前の予約明細は${MAX_RESERVATION_IMPORT_BATCH_ROWS}行までです`)
    }

    const payload = input as unknown as Prisma.InputJsonValue
    await tx.integrationImportChunk.upsert({
      where: { batchId_chunkIndex: { batchId: batch.id, chunkIndex: batchInput.chunkIndex } },
      update: { payload, rowCount: input.rows.length },
      create: {
        tenantId: hotel.tenantId,
        batchId: batch.id,
        chunkIndex: batchInput.chunkIndex,
        rowCount: input.rows.length,
        payload,
      },
    })

    const receivedChunks = await tx.integrationImportChunk.count({ where: { batchId: batch.id } })
    if (receivedChunks < batchInput.chunkCount) {
      return {
        status: 'PENDING',
        tenantId: hotel.tenantId,
        batch: { id: batchInput.id, chunkIndex: batchInput.chunkIndex, chunkCount: batchInput.chunkCount },
        receivedChunks,
      }
    }

    const stored = await tx.integrationImportChunk.findMany({
      where: { batchId: batch.id },
      orderBy: { chunkIndex: 'asc' },
      select: { chunkIndex: true, payload: true },
    })
    if (stored.length !== batchInput.chunkCount || stored.some((chunk, index) => chunk.chunkIndex !== index)) {
      throw new BadRequestError('分割取り込みの番号がそろっていません。最初から送り直してください')
    }

    const payloads = stored.map((chunk) => chunk.payload as unknown as IntegrationImportReservationsInput)
    assertStoredPayloads(payloads, batchInput, input)
    const mergedRows = mergeRows(payloads)

    const result = await importReservationsService({
      hotelId: input.hotelId,
      dryRun: input.dryRun,
      mode: input.mode,
      stayFrom: batchInput.stayFrom,
      stayTo: batchInput.stayTo,
      rows: mergedRows,
    })

    await tx.integrationImportChunk.deleteMany({ where: { batchId: batch.id } })
    await tx.integrationImportBatch.update({
      where: { id: batch.id },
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
