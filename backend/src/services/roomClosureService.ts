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

/** 部屋タイプはそのホテルのものか。止める室数は、重なる日の登録と合わせて客室数（タイプなら室数）を超えないか */
async function checkClosure(
  db: ClosureDb,
  hotelId: string,
  input: { roomTypeId?: string | null; startDate: string; endDate: string; rooms: number },
  excludeId?: string
) {
  const hotel = await db.hotel.findFirst({ where: { id: hotelId, isActive: true }, select: { tenantId: true, totalRooms: true } })
  if (!hotel) throw new NotFoundError('ホテル')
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

/**
 * 取得 PC からの取り込み。externalCode で更新・追加し、replaceFrom〜replaceTo にかかる PMS 由来の登録のうち
 * 送らなかったものは消す（PMS で解除された故障部屋）。画面で登録したもの（externalCode なし）は触らない
 */
export async function importRoomClosuresService(input: ImportRoomClosuresInput) {
  const hotel = await loadImportHotel(input.hotelId)
  const roomTypes = await prisma.roomType.findMany({ where: { hotelId: hotel.id }, select: { id: true, code: true, count: true } })
  const typeOf = new Map(roomTypes.map((t) => [t.code.toUpperCase(), t]))
  const errors = new RowErrors()
  input.rows.forEach((row, index) => {
    errors.duplicate(index, 'externalCode', row.externalCode, `番号 ${row.externalCode}`)
    if (row.roomTypeCode && !typeOf.has(row.roomTypeCode.toUpperCase())) {
      errors.add(index, 'roomTypeCode', `部屋タイプ ${row.roomTypeCode} が登録されていません`)
    }
    const limit = row.roomTypeCode ? (typeOf.get(row.roomTypeCode.toUpperCase())?.count ?? hotel.totalRooms) : hotel.totalRooms
    if (row.rooms > limit) errors.add(index, 'rooms', `室数 ${row.rooms} が${row.roomTypeCode ? '部屋タイプの室数' : '客室数'}を超えています`)
  })
  const rowErrors: RowError[] = errors.list
  rejectRows(rowErrors)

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
  if (input.dryRun) return (await replacementState(prisma)).summary
  return prisma.$transaction(async (tx) => {
    // 画面からの登録・更新と同じ鍵で直列化し、消す対象を読んでから書き込むまでに別の PMS 取り込みが入らないようにする
    await lockRoomClosures(tx, hotel.id)
    const { removed, summary } = await replacementState(tx)
    if (removed.length > 0) await tx.roomClosure.deleteMany({ where: { id: { in: removed.map((r) => r.id) } } })
    for (const row of input.rows) {
      const data = {
        roomTypeId: row.roomTypeCode ? (typeOf.get(row.roomTypeCode.toUpperCase())?.id ?? null) : null,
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
