import type { Prisma } from '@prisma/client'
import { hasChangedFields } from '../lib/objectChanges.js'
import { prisma } from '../lib/prisma.js'
import { NotFoundError, BadRequestError } from '../middlewares/errorHandler.js'
import type { CreateEventInput, ImportEventsInput, UpdateEventInput } from '../lib/validators.js'
import { commitImport, loadImportHotel, rejectRows, RowErrors, toDate, type ImportSummary } from './imports/importKit.js'

/** 期間を指定しないときに返す最大件数（#90）。期間を指定すれば 366 日以内で全件 */
export const MAX_EVENTS_WITHOUT_RANGE = 500

/**
 * イベント一覧（F-DP-07）。期間は任意 — 指定期間と重なるイベントを返す。
 * 期間を省略したときは件数に上限を設ける（全件を1リクエストで返させない — #90）
 */
export async function getEventsService(hotelId: string, startDate?: Date, endDate?: Date) {
  const unbounded = !startDate && !endDate
  return prisma.event.findMany({
    where: {
      hotelId,
      ...(startDate && { endDate: { gte: startDate } }),
      ...(endDate && { startDate: { lte: endDate } }),
    },
    orderBy: { startDate: 'asc' },
    ...(unbounded && { take: MAX_EVENTS_WITHOUT_RANGE }),
  })
}

const eventKey = (name: string, startDate: Date) => `${name}\u0000${startDate.toISOString().slice(0, 10)}`

async function lockEvents(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('event-write'), hashtext(${hotelId}))`
}

/** 取り込みが上書きのキーに使う「同じ名前・同じ開始日」のイベントを1件に保つ */
async function ensureEventKeyFree(
  tx: Prisma.TransactionClient,
  hotelId: string,
  name: string,
  startDate: Date,
  excludeId?: string
): Promise<void> {
  const duplicate = await tx.event.findFirst({
    where: { hotelId, name, startDate, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { id: true },
  })
  if (duplicate) {
    throw new BadRequestError('同じ名前・同じ開始日のイベントが登録されています', [
      { field: 'name', message: `「${name}」（${startDate.toISOString().slice(0, 10)}〜）は既に登録されています` },
    ])
  }
}

/**
 * イベント登録（オペレーターも登録可 — F-DP-07）
 */
export async function createEventService(input: CreateEventInput, createdByUserId: string) {
  const hotel = await prisma.hotel.findFirst({ where: { id: input.hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  return prisma.$transaction(async (tx) => {
    await lockEvents(tx, input.hotelId)
    await ensureEventKeyFree(tx, input.hotelId, input.name, input.startDate)
    return tx.event.create({
      data: { ...input, tenantId: hotel.tenantId, createdByUserId },
    })
  })
}

/**
 * 更新後の開始日≦終了日を検証する（純関数）。
 * updateEventSchema は partial のため zod の refine が効かず、片方だけ更新して
 * 開始日 > 終了日 にできてしまう。既存値とマージして検証する（S-4）
 */
export function assertEventDateRange(
  existing: { startDate: Date; endDate: Date },
  patch: { startDate?: Date; endDate?: Date }
): void {
  const startDate = patch.startDate ?? existing.startDate
  const endDate = patch.endDate ?? existing.endDate
  if (startDate > endDate) {
    throw new BadRequestError('開始日は終了日以前である必要があります', [
      { field: 'startDate', message: '開始日は終了日以前である必要があります' },
    ])
  }
}

/**
 * イベント更新（hotelId 条件を含めることでテナント越え更新を防ぐ）。
 * 更新前の値も返し、呼び出し側が監査ログの oldValue に使う（S-6）
 */
export async function updateEventService(id: string, hotelId: string, data: UpdateEventInput) {
  return prisma.$transaction(async (tx) => {
    // イベントを書く処理と同じ鍵で直列化する。
    // 既存行を読んでから別トランザクションで書くと、同時編集がどちらも古い終了日/開始日と突き合わせて
    // 期間を逆転させたり、人の修正をエージェント保存が上書きしたりする
    await lockEvents(tx, hotelId)
    // 読んでから書くまで行をロックする。ロックしないと、AI収集の更新が間に入ったあとでも
    // 画面に残っていた古い値を「変更なし」と勘違いして書き戻し、sourceUrl だけ新しい状態を残す
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT "id" FROM "Event" WHERE "id" = ${id} AND "hotelId" = ${hotelId} FOR UPDATE
    `
    if (!locked[0]) throw new NotFoundError('イベント')
    const existing = await tx.event.findFirst({ where: { id, hotelId } })
    if (!existing) throw new NotFoundError('イベント')

    assertEventDateRange(existing, data)
    const nextName = data.name ?? existing.name
    const nextStartDate = data.startDate ?? existing.startDate
    if (nextName !== existing.name || nextStartDate.getTime() !== existing.startDate.getTime()) {
      await ensureEventKeyFree(tx, hotelId, nextName, nextStartDate, id)
    }

    const result = await tx.event.updateMany({
      where: { id, hotelId },
      // 実際に値を変えたときだけ、そのイベントは人が管理する行になる。source を agent のまま残すと、
      // 次の外部要因エージェント実行で人の修正が上書きされ、「AI収集」の表示だけが残る。
      // 内容を変えずに保存しただけでは manual にしない（AI収集の更新を止めない）
      data: { ...data, ...(existing.source === 'agent' && hasChangedFields(existing, data) ? { source: 'manual', sourceUrl: null } : {}) },
    })
    if (result.count === 0) throw new NotFoundError('イベント')
    const updated = await tx.event.findUnique({ where: { id } })
    return { before: existing, after: updated }
  })
}

/**
 * イベント削除（hotelId 条件を含めることでテナント越え削除を防ぐ）。
 * 削除した行を返し、呼び出し側が監査ログの oldValue / tenantId に使う（S-6）
 */
export async function deleteEventService(id: string, hotelId: string) {
  return prisma.$transaction(async (tx) => {
    // 登録・更新・CSV取り込みと同じ鍵に載せ、取り込みが更新しようとしている行を途中で消さない
    await lockEvents(tx, hotelId)
    const existing = await tx.event.findFirst({ where: { id, hotelId } })
    if (!existing) throw new NotFoundError('イベント')

    const result = await tx.event.deleteMany({ where: { id, hotelId } })
    if (result.count === 0) throw new NotFoundError('イベント')
    return existing
  })
}

// ======================================
// イベントの取り込み（外部需要動向の規定フォーム — 2026-10）
// ======================================

/** 取り込む行の検証（純関数）: 開始日 ≦ 終了日、ファイル内で同じ名前・同じ開始日の行が重なっていないか */
export function findEventImportRowErrors(rows: ImportEventsInput['rows']): Array<{ field: string; message: string }> {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    if (row.startDate > row.endDate) {
      errors.add(index, 'endDate', `終了日 ${row.endDate} が開始日 ${row.startDate} より前です`)
    }
    errors.duplicate(index, 'name', `${row.name}\u0000${row.startDate}`, `「${row.name}」（${row.startDate}〜）`, 'event')
  })
  return errors.list
}

export type ImportEventsResult = ImportSummary

function duplicateExistingEventKeys(events: Array<{ name: string; startDate: Date }>): Array<{ name: string; startDate: string }> {
  const seen = new Set<string>()
  const duplicated = new Map<string, { name: string; startDate: string }>()
  for (const event of events) {
    const key = eventKey(event.name, event.startDate)
    if (seen.has(key)) duplicated.set(key, { name: event.name, startDate: event.startDate.toISOString().slice(0, 10) })
    seen.add(key)
  }
  return [...duplicated.values()]
}

/**
 * イベントをまとめて登録する。同じホテル・同じ名前・同じ開始日のイベントは上書きする（何度取り込んでも増えない）。
 * 全行を検証してから1トランザクションで書く（1行でも不正なら何も書かない — imports/importKit.ts の共通部品）
 */
export async function importEventsService(input: ImportEventsInput, userId: string): Promise<ImportEventsResult> {
  const hotel = await loadImportHotel(input.hotelId)
  rejectRows(findEventImportRowErrors(input.rows))

  const rejectDuplicateExisting = (events: Array<{ name: string; startDate: Date }>) => {
    const duplicated = duplicateExistingEventKeys(events)
    if (duplicated.length === 0) return
    throw new BadRequestError('同じ名前・同じ開始日のイベントが複数登録されているため取り込めません。重複を削除してください', duplicated.map((d) => ({
      field: `rows.${input.rows.findIndex((r) => r.name === d.name && r.startDate === d.startDate)}.name`,
      message: `「${d.name}」（${d.startDate}〜）が複数登録されています`,
    })))
  }

  const existing = await prisma.event.findMany({
    where: { hotelId: hotel.id, OR: input.rows.map((r) => ({ name: r.name, startDate: toDate(r.startDate) })) },
    select: { id: true, name: true, startDate: true },
  })
  rejectDuplicateExisting(existing)
  const existingByKey = new Map(existing.map((e) => [eventKey(e.name, e.startDate), e.id]))
  const updated = input.rows.filter((r) => existingByKey.has(`${r.name}\u0000${r.startDate}`)).length

  return commitImport({
    hotel,
    dryRun: input.dryRun,
    dates: input.rows.map((r) => r.startDate),
    endDates: input.rows.map((r) => r.endDate),
    existing: updated,
    write: async (tx) => {
      // イベントを書く処理同士で重複を作らないよう、ホテルごとに直列化する
      await lockEvents(tx, hotel.id)
      // 確認のあとに別の取り込み・登録が入っていても上書きの対象を取り違えないよう、書く直前に照合し直す
      const current = await tx.event.findMany({
        where: { hotelId: hotel.id, OR: input.rows.map((r) => ({ name: r.name, startDate: toDate(r.startDate) })) },
        select: { id: true, name: true, startDate: true },
      })
      rejectDuplicateExisting(current)
      const currentByKey = new Map(current.map((e) => [eventKey(e.name, e.startDate), e.id]))
      // 件数の確認もロックの内側でやり直す。ロック待ちの間に同じイベントが作られると、
      // 待つ前に読んだ件数では作成・更新の内訳が実際の書き込みとずれる
      const lockedUpdated = input.rows.filter((r) => currentByKey.has(`${r.name}\u0000${r.startDate}`)).length
      for (const row of input.rows) {
        const data = {
          name: row.name,
          type: row.type,
          startDate: toDate(row.startDate),
          endDate: toDate(row.endDate),
          location: row.location ?? null,
          expectedImpact: row.expectedImpact ?? null,
          description: row.description ?? null,
          excludeFromHistory: row.excludeFromHistory ?? false,
          // CSVで人が上書きした行は人が管理する行にする。agent のままだと次回の収集で上書きされる
          source: 'manual',
          sourceUrl: null,
        }
        const id = currentByKey.get(`${row.name}\u0000${row.startDate}`)
        if (id) {
          await tx.event.updateMany({ where: { id, hotelId: hotel.id }, data })
        } else {
          await tx.event.create({ data: { ...data, hotelId: hotel.id, tenantId: hotel.tenantId, createdByUserId: userId } })
        }
      }
      return { existing: lockedUpdated }
    },
  })
}
