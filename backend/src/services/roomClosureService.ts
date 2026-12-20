import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { todayJst } from '../lib/date.js'
import { BadRequestError, NotFoundError } from '../middlewares/errorHandler.js'
import type {
  CreateRoomClosureInput,
  ImportRoomClosuresInput,
  RoomClosuresQuery,
  UpdateRoomClosureInput,
} from '../lib/validators.js'
import { closedRoomsOn } from './capacity.js'
import { loadImportHotel, rejectRows, RowErrors, toDate, type RowError } from './imports/importKit.js'

// 販売停止（故障・改装・休館 — はいむるぶし導入計画 P1-3）の登録と、取得 PC からの取り込み。
// 稼働率・RevPAR の分母（販売可能室数 — capacity.ts）と在庫表の故障部屋に使う。
// 結果の出た日は、日次実績を取り込んだときの販売可能室数（DailyData.availableRooms）がそのまま残る（あとで登録しても変わらない）。

const DAY_MS = 86_400_000
const iso = (d: Date) => d.toISOString().slice(0, 10)

const CLOSURE_SELECT = {
  id: true,
  tenantId: true,
  hotelId: true,
  roomTypeId: true,
  kind: true,
  startDate: true,
  endDate: true,
  rooms: true,
  reason: true,
  externalCode: true,
  roomType: { select: { name: true, code: true } },
} as const

function toView(c: {
  id: string
  tenantId: string
  hotelId: string
  roomTypeId: string | null
  kind: string
  startDate: Date
  endDate: Date
  rooms: number
  reason: string | null
  externalCode: string | null
  roomType: { name: string; code: string } | null
}) {
  return {
    id: c.id,
    tenantId: c.tenantId,
    hotelId: c.hotelId,
    roomTypeId: c.roomTypeId,
    roomTypeName: c.roomType?.name ?? null,
    kind: c.kind,
    startDate: iso(c.startDate),
    endDate: iso(c.endDate),
    rooms: c.rooms,
    reason: c.reason,
    // 取得 PC から入ったもの（PMS が正。画面では直さない）
    fromPms: c.externalCode != null,
  }
}

/** 一覧。既定は今日の30日前から先 */
export async function listRoomClosuresService(q: RoomClosuresQuery) {
  const from = q.from ? toDate(q.from) : new Date(todayJst().getTime() - 30 * DAY_MS)
  const rows = await prisma.roomClosure.findMany({
    where: { hotelId: q.hotelId, endDate: { gte: from }, ...(q.to ? { startDate: { lte: toDate(q.to) } } : {}) },
    orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }],
    select: CLOSURE_SELECT,
  })
  return rows.map(toView)
}

type ClosureDb = Prisma.TransactionClient | typeof prisma

async function lockRoomClosures(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-closure-write'), hashtext(${hotelId}))`
}

async function lockRoomTypes(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-type-create'), hashtext(${hotelId}))`
}

/** 客室数の変更と同じホテル行ロックを取り、書き込み時点の客室数を返す */
async function lockHotelCapacityRow(tx: Prisma.TransactionClient, hotelId: string): Promise<{ tenantId: string; totalRooms: number }> {
  const rows = await tx.$queryRaw<Array<{ tenantId: string; totalRooms: number }>>`
    SELECT "tenantId", "totalRooms" FROM "Hotel" WHERE "id" = ${hotelId} AND "isActive" = true FOR UPDATE
  `
  const hotel = rows[0]
  if (!hotel) throw new NotFoundError('ホテル')
  return hotel
}

/** 部屋タイプはそのホテルのものか。止める室数は、重なる日の登録と合わせて客室数（タイプなら室数）を超えないか */
async function checkClosure(
  db: Prisma.TransactionClient,
  hotelId: string,
  input: { roomTypeId?: string | null; startDate: string; endDate: string; rooms: number },
  excludeId?: string
) {
  const hotel = await lockHotelCapacityRow(db, hotelId)
  let limit = hotel.totalRooms
  if (input.roomTypeId) {
    const roomType = await db.roomType.findFirst({ where: { id: input.roomTypeId, hotelId }, select: { count: true } })
    if (!roomType) throw new BadRequestError('部屋タイプがこのホテルにありません', [{ field: 'roomTypeId', message: '部屋タイプがこのホテルにありません' }])
    limit = roomType.count
  }
  const start = toDate(input.startDate)
  const end = toDate(input.endDate)
  const others = await db.roomClosure.findMany({
    where: { hotelId, startDate: { lte: end }, endDate: { gte: start }, ...(excludeId ? { id: { not: excludeId } } : {}) },
    select: { startDate: true, endDate: true, rooms: true, roomTypeId: true },
  })
  for (let t = start.getTime(); t <= end.getTime(); t += DAY_MS) {
    const day = new Date(t)
    const total = closedRoomsOn(others, day) + input.rooms
    const sameType = input.roomTypeId ? closedRoomsOn(others, day, input.roomTypeId) + input.rooms : total
    if (total > hotel.totalRooms || sameType > limit) {
      throw new BadRequestError('止める室数が客室数を超えます', [
        { field: 'rooms', message: `${iso(day)} に止める室数が${input.roomTypeId ? '部屋タイプの室数' : '客室数'}を超えます` },
      ])
    }
  }
  return hotel
}

export async function createRoomClosureService(input: CreateRoomClosureInput) {
  return prisma.$transaction(async (tx) => {
    // タイプ別の上限は室数マスタに依存する。マスタ更新・重なる登録の両方と同じ鍵を
    // この順で取り、古い室数で検査した停止を書かない
    if (input.roomTypeId) await lockRoomTypes(tx, input.hotelId)
    // 重なる登録を読んでから書くまでを直列化する。同時登録だと、どちらも相手を見ずに
    // 客室数を超える停止を作れる
    await lockRoomClosures(tx, input.hotelId)
    const hotel = await checkClosure(tx, input.hotelId, input)
    const created = await tx.roomClosure.create({
      data: {
        tenantId: hotel.tenantId,
        hotelId: input.hotelId,
        roomTypeId: input.roomTypeId ?? null,
        kind: input.kind ?? 'OUT_OF_ORDER',
        startDate: toDate(input.startDate),
        endDate: toDate(input.endDate),
        rooms: input.rooms,
        reason: input.reason ?? null,
      },
      select: CLOSURE_SELECT,
    })
    return toView(created)
  })
}

async function findOwn(id: string, hotelId: string, db: ClosureDb = prisma) {
  const found = await db.roomClosure.findFirst({ where: { id, hotelId }, select: CLOSURE_SELECT })
  if (!found) throw new NotFoundError('販売停止')
  if (found.externalCode != null) {
    throw new BadRequestError('PMS から取り込んだ販売停止は、PMS で直してください')
  }
  return found
}

export async function updateRoomClosureService(id: string, input: UpdateRoomClosureInput) {
  return prisma.$transaction(async (tx) => {
    if (input.roomTypeId) await lockRoomTypes(tx, input.hotelId)
    await lockRoomClosures(tx, input.hotelId)
    const before = await findOwn(id, input.hotelId, tx)
    await checkClosure(tx, input.hotelId, input, id)
    const after = await tx.roomClosure.update({
      where: { id },
      data: {
        roomTypeId: input.roomTypeId ?? null,
        kind: input.kind ?? before.kind,
        startDate: toDate(input.startDate),
        endDate: toDate(input.endDate),
        rooms: input.rooms,
        reason: input.reason ?? null,
      },
      select: CLOSURE_SELECT,
    })
    return { before: toView(before), after: toView(after) }
  })
}

export async function deleteRoomClosureService(id: string, hotelId: string) {
  return prisma.$transaction(async (tx) => {
    // 登録・更新・PMS取り込みと同じ鍵に載せ、更新中の行を取りこぼさない
    await lockRoomClosures(tx, hotelId)
    const before = await findOwn(id, hotelId, tx)
    const result = await tx.roomClosure.deleteMany({ where: { id, hotelId } })
    if (result.count === 0) throw new NotFoundError('販売停止')
    return toView(before)
  })
}

interface CapacitySpan {
  startDate: Date
  endDate: Date
  rooms: number
  roomTypeId: string | null
  /** タイプ別の入力行か。画面登録と同じく、この行のある日だけタイプの上限を確かめる */
  validateType?: boolean
}

interface CapacityRoomType {
  id: string
  code: string
  count: number
}

type CapacityViolation =
  | { kind: 'total'; date: string; closed: number; limit: number }
  | { kind: 'roomType'; date: string; closed: number; limit: number; code: string }

/** 重なりを日ごとに展開せず、境界だけで合計を確かめる（取り込みは最大2000行・期間は長くなりうる） */
function firstCapacityViolation(spans: CapacitySpan[], totalRooms: number, roomTypes: CapacityRoomType[]): CapacityViolation | null {
  const events: Array<{ at: number; total: number; hotelWide: number; typeId: string | null; typeRooms: number; incomingTypeRooms: number }> = []
  for (const span of spans) {
    for (const sign of [1, -1]) {
      const at = sign === 1 ? span.startDate.getTime() : span.endDate.getTime() + DAY_MS
      const rooms = span.rooms * sign
      events.push({
        at,
        total: rooms,
        hotelWide: span.roomTypeId == null ? rooms : 0,
        typeId: span.roomTypeId,
        typeRooms: span.roomTypeId == null ? 0 : rooms,
        incomingTypeRooms: span.roomTypeId == null || !span.validateType ? 0 : rooms,
      })
    }
  }
  events.sort((a, b) => a.at - b.at)

  let total = 0
  let hotelWide = 0
  const byType = new Map<string, number>()
  const incomingByType = new Map<string, number>()
  let index = 0
  while (index < events.length) {
    const at = events[index].at
    while (index < events.length && events[index].at === at) {
      const event = events[index]
      total += event.total
      hotelWide += event.hotelWide
      if (event.typeId) {
        byType.set(event.typeId, (byType.get(event.typeId) ?? 0) + event.typeRooms)
        incomingByType.set(event.typeId, (incomingByType.get(event.typeId) ?? 0) + event.incomingTypeRooms)
      }
      index += 1
    }
    const date = iso(new Date(at))
    if (total > totalRooms) return { kind: 'total', date, closed: total, limit: totalRooms }
    for (const type of roomTypes) {
      if ((incomingByType.get(type.id) ?? 0) <= 0) continue
      const closed = hotelWide + (byType.get(type.id) ?? 0)
      if (closed > type.count) return { kind: 'roomType', date, closed, limit: type.count, code: type.code }
    }
  }
  return null
}

function throwIfCapacityViolation(spans: CapacitySpan[], totalRooms: number, roomTypes: CapacityRoomType[]): void {
  const violation = firstCapacityViolation(spans, totalRooms, roomTypes)
  if (!violation) return
  if (violation.kind === 'total') {
    throw new BadRequestError('止める室数が客室数を超えます', [
      { field: 'rows', message: `${violation.date} に止める室数の合計 ${violation.closed} が客室数 ${violation.limit} を超えます` },
    ])
  }
  throw new BadRequestError('止める室数が客室数を超えます', [
    { field: 'rows', message: `${violation.date} に止める室数の合計 ${violation.closed} が部屋タイプ ${violation.code} の室数 ${violation.limit} を超えます` },
  ])
}

/** 置き換え後の状態で、重なる日の合計が画面登録と同じ上限に収まるか確かめる */
async function assertImportCapacity(
  db: ClosureDb,
  hotel: { id: string; totalRooms: number },
  input: ImportRoomClosuresInput,
  roomTypes: CapacityRoomType[],
  typeOf: Map<string, CapacityRoomType>,
  removed: Array<{ id: string }>
): Promise<void> {
  const rowStarts = input.rows.map((row) => toDate(row.startDate).getTime())
  const rowEnds = input.rows.map((row) => toDate(row.endDate).getTime())
  const validateFrom = new Date(Math.min(toDate(input.replaceFrom).getTime(), ...rowStarts))
  const validateTo = new Date(Math.max(toDate(input.replaceTo).getTime(), ...rowEnds))
  const overlapping = await db.roomClosure.findMany({
    where: { hotelId: hotel.id, startDate: { lte: validateTo }, endDate: { gte: validateFrom } },
    select: { id: true, externalCode: true, startDate: true, endDate: true, rooms: true, roomTypeId: true },
  })
  const sent = new Set(input.rows.map((row) => row.externalCode))
  const removedIds = new Set(removed.map((row) => row.id))
  const retained = overlapping.filter((row) =>
    !removedIds.has(row.id) && !(row.externalCode != null && sent.has(row.externalCode))
  )
  const incoming = input.rows.map((row) => ({
    startDate: toDate(row.startDate),
    endDate: toDate(row.endDate),
    rooms: row.rooms,
    roomTypeId: row.roomTypeCode ? (typeOf.get(row.roomTypeCode.toUpperCase())?.id ?? null) : null,
    validateType: row.roomTypeCode != null,
  }))
  throwIfCapacityViolation([...retained, ...incoming], hotel.totalRooms, roomTypes)
}

/**
 * 取得 PC からの取り込み。externalCode で更新・追加し、replaceFrom〜replaceTo にかかる PMS 由来の登録のうち
 * 送らなかったものは消す（PMS で解除された故障部屋）。画面で登録したもの（externalCode なし）は触らない
 */
type RoomClosureImportRow = ImportRoomClosuresInput['rows'][number]

function findRoomClosureImportRowErrors(rows: RoomClosureImportRow[], roomTypes: CapacityRoomType[], totalRooms: number): RowError[] {
  const typeOf = new Map(roomTypes.map((t) => [t.code.toUpperCase(), t]))
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    errors.duplicate(index, 'externalCode', row.externalCode, `番号 ${row.externalCode}`)
    if (row.roomTypeCode && !typeOf.has(row.roomTypeCode.toUpperCase())) {
      errors.add(index, 'roomTypeCode', `部屋タイプ ${row.roomTypeCode} が登録されていません`)
    }
    const limit = row.roomTypeCode ? (typeOf.get(row.roomTypeCode.toUpperCase())?.count ?? totalRooms) : totalRooms
    if (row.rooms > limit) errors.add(index, 'rooms', `室数 ${row.rooms} が${row.roomTypeCode ? '部屋タイプの室数' : '客室数'}を超えています`)
  })
  return errors.list
}

async function loadImportRoomTypes(db: ClosureDb, hotelId: string): Promise<CapacityRoomType[]> {
  return db.roomType.findMany({ where: { hotelId }, select: { id: true, code: true, count: true } })
}

const importTypeOf = (roomTypes: CapacityRoomType[]) => new Map(roomTypes.map((t) => [t.code.toUpperCase(), t]))

export async function importRoomClosuresService(input: ImportRoomClosuresInput) {
  const hotel = await loadImportHotel(input.hotelId)
  const roomTypes = await loadImportRoomTypes(prisma, hotel.id)
  const typeOf = importTypeOf(roomTypes)
  rejectRows(findRoomClosureImportRowErrors(input.rows, roomTypes, hotel.totalRooms))

  const from = toDate(input.replaceFrom)
  const to = toDate(input.replaceTo)
  const sent = new Set(input.rows.map((r) => r.externalCode))
  const replacementState = async (db: ClosureDb) => {
    const existing = await db.roomClosure.findMany({
      where: { hotelId: hotel.id, externalCode: { not: null } },
      select: { id: true, externalCode: true, startDate: true, endDate: true },
    })
    const removed = existing.filter((e) => !sent.has(e.externalCode as string) && e.startDate <= to && e.endDate >= from)
    const known = new Set(existing.map((e) => e.externalCode))
    return {
      removed,
      summary: {
        tenantId: hotel.tenantId,
        dryRun: input.dryRun ?? false,
        created: input.rows.filter((r) => !known.has(r.externalCode)).length,
        updated: input.rows.filter((r) => known.has(r.externalCode)).length,
        removed: removed.length,
        rows: input.rows,
      },
    }
  }
  if (input.dryRun) {
    const { removed, summary } = await replacementState(prisma)
    await assertImportCapacity(prisma, hotel, input, roomTypes, typeOf, removed)
    return summary
  }
  return prisma.$transaction(async (tx) => {
    // 上限に使う室数マスタ・客室数の更新と、画面からの登録・更新の両方と同じ鍵をこの順で取り、
    // 消す対象と上限を書き込み時点の値で確認し直す
    await lockRoomTypes(tx, hotel.id)
    await lockRoomClosures(tx, hotel.id)
    const lockedHotel = await lockHotelCapacityRow(tx, hotel.id)
    const lockedRoomTypes = await loadImportRoomTypes(tx, hotel.id)
    const lockedTypeOf = importTypeOf(lockedRoomTypes)
    rejectRows(findRoomClosureImportRowErrors(input.rows, lockedRoomTypes, lockedHotel.totalRooms))
    const { removed, summary } = await replacementState(tx)
    await assertImportCapacity(tx, { ...hotel, totalRooms: lockedHotel.totalRooms }, input, lockedRoomTypes, lockedTypeOf, removed)
    if (removed.length > 0) await tx.roomClosure.deleteMany({ where: { id: { in: removed.map((r) => r.id) } } })
    for (const row of input.rows) {
      const data = {
        roomTypeId: row.roomTypeCode ? (lockedTypeOf.get(row.roomTypeCode.toUpperCase())?.id ?? null) : null,
        kind: row.kind ?? 'OUT_OF_ORDER',
        startDate: toDate(row.startDate),
        endDate: toDate(row.endDate),
        rooms: row.rooms,
        reason: row.reason ?? null,
      } as const
      await tx.roomClosure.upsert({
        where: { hotelId_externalCode: { hotelId: hotel.id, externalCode: row.externalCode } },
        update: data,
        create: { tenantId: hotel.tenantId, hotelId: hotel.id, externalCode: row.externalCode, ...data },
      })
    }
    return summary
  })
}
