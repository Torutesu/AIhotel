import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { todayJst } from '../lib/date.js'
import { commitImport, loadImportHotel, rejectRows, RowErrors, toDate, type ImportSummary } from './imports/importKit.js'
import type { ImportReviewScoresInput } from '../lib/validators.js'

// 口コミ評価点の取り込み（F-ANA-04 / R-4-4）。
// 自動収集（Phase 4）ではなく、CSV/API・連携キーから届いた観測値を入れる。
// 画面は月ごとの推移だけを使うので、取得日はその月の観測値として月初にそろえる。
// 同じ月・取得元をもう一度取り込んだときは評価点を上書きする。口コミ件数は送られたときだけ更新する。

type ReviewScoreImportRow = ImportReviewScoresInput['rows'][number]

/** 取得日を月ごとの観測値（月初の date-only）にそろえる */
export function reviewScoreMonth(capturedDate: string): string {
  return `${capturedDate.slice(0, 7)}-01`
}

/** 取得元は大文字小文字で別データに分かれないよう、表示用の場合分けの前に小文字へそろえる */
export function normalizeReviewSource(source: string): string {
  return source.trim().toLowerCase()
}

async function lockReviewScoreImport(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('review-score-import'), hashtext(${hotelId}))`
}

function normalizeRows(rows: ReviewScoreImportRow[]) {
  return rows.map((row, index) => ({
    row,
    index,
    capturedDate: reviewScoreMonth(row.capturedDate),
    capturedAt: toDate(reviewScoreMonth(row.capturedDate)),
    source: normalizeReviewSource(row.source),
  }))
}

export async function importReviewScoresService(input: ImportReviewScoresInput): Promise<ImportSummary> {
  const hotel = await loadImportHotel(input.hotelId)
  const rows = normalizeRows(input.rows)

  const errors = new RowErrors()
  const currentMonth = reviewScoreMonth(todayJst().toISOString().slice(0, 10))
  for (const { index, capturedDate, source } of rows) {
    errors.duplicate(index, 'source', `${capturedDate}:${source}`, `取得月 ${capturedDate.slice(0, 7)}・取得元「${source}」`, 'month-source')
    if (capturedDate > currentMonth) errors.add(index, 'capturedDate', '取得日は未来の月にできません')
  }
  rejectRows(errors.list)

  const existing = await prisma.reviewScore.count({
    where: {
      tenantId: hotel.tenantId,
      hotelId: hotel.id,
      OR: rows.map(({ capturedAt, source }) => ({ capturedAt, source })),
    },
  })

  let lockedExisting: number | undefined
  const summary = await commitImport({
    hotel,
    dryRun: input.dryRun,
    dates: rows.map(({ capturedDate }) => capturedDate),
    existing,
    write: async (tx) => {
      // 口コミ評価点を書く通常経路は取り込みだけなので、同じホテルの取り込みを直列化する
      await lockReviewScoreImport(tx, hotel.id)
      // 件数の確認もロックの内側でやり直す。ロック待ちの間に同じ月・取得元が作られると、
      // 待つ前に読んだ件数では作成・更新の内訳が実際の upsert とずれる
      lockedExisting = await tx.reviewScore.count({
        where: {
          tenantId: hotel.tenantId,
          hotelId: hotel.id,
          OR: rows.map(({ capturedAt, source }) => ({ capturedAt, source })),
        },
      })
      for (const { row, capturedAt, source } of rows) {
        // score は行の主な値なので必ず更新する。reviewCount は列を送らなかったとき既存値を残し、
        // 明示した null だけを「消す」として書く（評価点だけの修正で件数を消さない）
        const updateValues = { score: row.score, ...(row.reviewCount !== undefined ? { reviewCount: row.reviewCount } : {}) }
        await tx.reviewScore.upsert({
          where: { hotelId_source_capturedAt: { hotelId: hotel.id, source, capturedAt } },
          update: updateValues,
          create: { hotelId: hotel.id, tenantId: hotel.tenantId, source, capturedAt, score: row.score, reviewCount: row.reviewCount ?? null },
        })
      }
    },
  })
  if (!input.dryRun && lockedExisting !== undefined) {
    return { ...summary, created: rows.length - lockedExisting, updated: lockedExisting }
  }
  return summary
}
