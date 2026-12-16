import { Prisma } from '@prisma/client'
import { hasChangedFields } from '../lib/objectChanges.js'
import { prisma } from '../lib/prisma.js'
import { ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import type { CreateNewHotelInput, ImportNewHotelsInput, UpdateNewHotelInput } from '../lib/validators.js'
import { commitImport, loadImportHotel, rejectRows, RowErrors, toDate, type ImportSummary } from './imports/importKit.js'

// 周辺の新規ホテル（開業予定・開業済み — 外部需要動向 2026-10）。
// 供給が増える時期を需要の見通しに入れるための記録。手入力と規定フォーム（CSV）の取り込みで登録する。
// どのクエリも hotelId で絞る（hotelId は requireHotelAccess でテナントを確かめ済み）。

/** 一覧（開業日の昇順） */
export async function listNewHotelsService(hotelId: string) {
  return prisma.newHotelOpening.findMany({ where: { hotelId }, orderBy: [{ openingDate: 'asc' }, { name: 'asc' }] })
}

const DUPLICATE_MESSAGE = '同じ名前・同じ開業日の新規ホテルが既に登録されています'

async function lockNewHotels(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('new-hotel-write'), hashtext(${hotelId}))`
}

/** 一意制約（ホテル・名前・開業日）の違反を 409 にする */
async function withDuplicateCheck<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run()
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictError(DUPLICATE_MESSAGE)
    throw err
  }
}

export async function createNewHotelService(input: CreateNewHotelInput, createdByUserId: string) {
  const hotel = await prisma.hotel.findFirst({ where: { id: input.hotelId, isActive: true }, select: { tenantId: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  return withDuplicateCheck(() => prisma.$transaction(async (tx) => {
    // CSV取り込み・AI収集と同じ鍵で直列化し、同じ開業日・名前の行を同時に作らない
    await lockNewHotels(tx, input.hotelId)
    return tx.newHotelOpening.create({ data: { ...input, tenantId: hotel.tenantId, createdByUserId } })
  }))
}

/** 更新。更新前の値も返し、呼び出し側が監査ログの oldValue に使う */
export async function updateNewHotelService(id: string, hotelId: string, data: UpdateNewHotelInput) {
  return prisma.$transaction(async (tx) => {
    // 登録・削除・CSV取り込み・AI収集と同じ鍵で直列化する
    await lockNewHotels(tx, hotelId)
    // 読んでから書くまで行をロックする（イベントと同じく、AI収集の更新が間に入ったら、
    // 画面に残っていた古い値を「変更なし」と勘違いして書き戻さない）
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "NewHotelOpening" WHERE "id" = ${id} AND "hotelId" = ${hotelId} FOR UPDATE
    `
    if (!locked[0]) throw new NotFoundError('新規ホテル')
    const before = await tx.newHotelOpening.findFirst({ where: { id, hotelId } })
    if (!before) throw new NotFoundError('新規ホテル')
    const result = await withDuplicateCheck(() => tx.newHotelOpening.updateMany({
      where: { id, hotelId },
      // 実際に値を変えたときだけ人が管理する行にする。agent のままだと次回の収集で人の修正が上書きされる。
      // 内容を変えずに保存しただけでは manual にしない（AI収集の更新を止めない）
      data: { ...data, ...(before.source === 'agent' && hasChangedFields(before, data) ? { source: 'manual', sourceUrl: null } : {}) },
    }))
    if (result.count === 0) throw new NotFoundError('新規ホテル')
    const after = await tx.newHotelOpening.findUnique({ where: { id } })
    return { before, after }
  })
}

export async function deleteNewHotelService(id: string, hotelId: string) {
  return prisma.$transaction(async (tx) => {
    // 登録・更新・CSV取り込み・AI収集と同じ鍵で直列化し、更新中の行を途中で消さない
    await lockNewHotels(tx, hotelId)
    const existing = await tx.newHotelOpening.findFirst({ where: { id, hotelId } })
    if (!existing) throw new NotFoundError('新規ホテル')
    const result = await tx.newHotelOpening.deleteMany({ where: { id, hotelId } })
    if (result.count === 0) throw new NotFoundError('新規ホテル')
    return existing
  })
}

const keyOf = (name: string, openingDate: string) => `${name}\u0000${openingDate}`

/**
 * 複数行を書く処理が同じ順序で行をロックするための比較。
 * CSV取り込みと外部要因エージェントが逆順の入力でもデッドロックしないよう、開業日→名前の固定順にする
 */
export function compareNewHotelOpeningKeys(
  a: { name: string; openingDate: string },
  b: { name: string; openingDate: string }
): number {
  if (a.openingDate !== b.openingDate) return a.openingDate < b.openingDate ? -1 : 1
  if (a.name !== b.name) return a.name < b.name ? -1 : 1
  return 0
}

/** 取り込む行の検証（純関数）: ファイル内で同じ名前・同じ開業日の行が重なっていないか */
export function findNewHotelImportRowErrors(rows: ImportNewHotelsInput['rows']): Array<{ field: string; message: string }> {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    errors.duplicate(index, 'name', keyOf(row.name, row.openingDate), `「${row.name}」（開業 ${row.openingDate}）`, 'newHotel')
  })
  return errors.list
}

export type ImportNewHotelsResult = ImportSummary

/**
 * まとめて登録する。同じホテル・同じ名前・同じ開業日の行は上書きする（何度取り込んでも増えない）。
 * 全行を検証してから1トランザクションで書く。書き込みは一意制約のキーで upsert するので、同時に取り込んでも重複しない
 */
export async function importNewHotelsService(input: ImportNewHotelsInput, userId: string): Promise<ImportNewHotelsResult> {
  const hotel = await loadImportHotel(input.hotelId)
  rejectRows(findNewHotelImportRowErrors(input.rows))

  const orderedRows = [...input.rows].sort(compareNewHotelOpeningKeys)
  const existing = await prisma.newHotelOpening.findMany({
    where: { hotelId: hotel.id, OR: orderedRows.map((r) => ({ name: r.name, openingDate: toDate(r.openingDate) })) },
    select: { id: true, name: true, openingDate: true },
  })
  const existingByKey = new Map(existing.map((e) => [keyOf(e.name, e.openingDate.toISOString().slice(0, 10)), e.id]))
  const updated = orderedRows.filter((r) => existingByKey.has(keyOf(r.name, r.openingDate))).length

  return commitImport({
    hotel,
    dryRun: input.dryRun,
    dates: orderedRows.map((r) => r.openingDate),
    existing: updated,
    write: async (tx) => {
      // 画面からの登録・更新・削除・AI収集と同じ鍵で直列化する
      await lockNewHotels(tx, hotel.id)
      // 件数の確認もロックの内側でやり直す。ロック待ちの間に同じ行が作られると、
      // 待つ前に読んだ件数では作成・更新の内訳が実際の upsert とずれる
      const current = await tx.newHotelOpening.findMany({
        where: { hotelId: hotel.id, OR: orderedRows.map((r) => ({ name: r.name, openingDate: toDate(r.openingDate) })) },
        select: { name: true, openingDate: true },
      })
      const currentKeys = new Set(current.map((e) => keyOf(e.name, e.openingDate.toISOString().slice(0, 10))))
      const lockedUpdated = orderedRows.filter((r) => currentKeys.has(keyOf(r.name, r.openingDate))).length
      for (const row of orderedRows) {
        const openingDate = toDate(row.openingDate)
        const fields = {
          rooms: row.rooms ?? null,
          category: row.category ?? null,
          location: row.location ?? null,
          distanceKm: row.distanceKm ?? null,
          expectedImpact: row.expectedImpact ?? null,
          notes: row.notes ?? null,
          // CSVで人が上書きした行は人が管理する行にする。agent のままだと次回の収集で上書きされる
          source: 'manual',
          sourceUrl: null,
        }
        await tx.newHotelOpening.upsert({
          where: { hotelId_name_openingDate: { hotelId: hotel.id, name: row.name, openingDate } },
          update: fields,
          create: { ...fields, name: row.name, openingDate, hotelId: hotel.id, tenantId: hotel.tenantId, createdByUserId: userId },
        })
      }
      return { existing: lockedUpdated }
    },
  })
}
