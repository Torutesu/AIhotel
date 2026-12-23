import { randomUUID } from 'node:crypto'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { logger } from '../utils/logger.js'
import { ConflictError } from '../middlewares/errorHandler.js'
import { todayJst } from '../lib/date.js'
import type { ImportBookingCurveInput, ImportOtbInput, ImportReservationsInput } from '../lib/validators.js'
import { countsAsSold, overlapsStayRange, reservationsToCurve } from './imports/reservationCurve.js'
import {
  commitImport,
  IMPORT_TX_TIMEOUT_MS,
  loadImportHotel,
  rejectRows,
  RowErrors,
  toDate,
  type ImportHotel,
  type ImportSummary,
  type RowError,
} from './imports/importKit.js'

// OTB（その時点の予約積上室数）の取り込み（#24 E2）。
// 「ある日の時点で、先の宿泊日に何室売れていたか」は後から作れないため、毎日1回取り込む。
// 取り込みは提供側が自動で行う（2026-09-23 決定）。手動アップロードと同じこの処理を、
// 運営のアカウントから定期的に呼び出す。
//
// BookingCurveData（宿泊日×残日数で1行）に upsert する。同じ日に2回取り込んだら上書き。
// 全行を検証してから1トランザクションで書く（#82 と同じ方針）。

const DAY_MS = 86_400_000

/** 行の検証（純関数） */
export function findOtbRowErrors(rows: ImportOtbInput['rows'], capturedDate: string, totalRooms: number): RowError[] {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    errors.duplicate(index, 'stayDate', row.stayDate, `宿泊日 ${row.stayDate}`)
    if (row.stayDate < capturedDate) {
      errors.add(
        index,
        'stayDate',
        `宿泊日 ${row.stayDate} が取込日 ${capturedDate} より前です（過去の宿泊日は日次実績として取り込んでください）`
      )
    }
    if (row.roomsBooked != null && row.roomsBooked > totalRooms) {
      errors.add(index, 'roomsBooked', `予約室数 ${row.roomsBooked} がホテルの客室数 ${totalRooms} を超えています`)
    }
  })
  return errors.list
}

/** OTB の受信日時（純関数）。今日の取得は今の時刻、過去の取得日はその日の 00:00（UTC） */
export function otbCapturedAt(capturedDate: string, today: string, now: Date): Date {
  return capturedDate < today ? toDate(capturedDate) : now
}

export type ImportOtbResult = ImportSummary & { capturedDate: string; skippedNoData: number }

// 予約明細・OTB・過去の予約積上は同じ BookingCurveData を書くため、同じ鍵で直列化する。
// 予約明細の取り込みで既存の明細から推移を作る間に OTB が入ると、作成/更新件数だけでなく
// 同じ残日数の値をどちらの観測で残すかも取り込みのたびに変わってしまう
export async function lockBookingCurveImport(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('reservation-import'), hashtext(${hotelId}))`
}

export async function importOtbService(input: ImportOtbInput): Promise<ImportOtbResult> {
  if (input.dryRun) return importOtbWithTx(input)
  return prisma.$transaction((tx) => importOtbWithTx(input, tx), { timeout: IMPORT_TX_TIMEOUT_MS })
}

async function importOtbWithTx(input: ImportOtbInput, tx?: Prisma.TransactionClient): Promise<ImportOtbResult> {
  const hotel = await loadImportHotel(input.hotelId)
  if (tx) await lockBookingCurveImport(tx, hotel.id)
  const db = tx ?? prisma
  const today = todayJst().toISOString().slice(0, 10)
  const capturedDate = input.capturedDate ?? today
  // 先の日付の取得日は、まだ来ていない時点の予約数になる（P0-3 と同じ理由で受け付けない）
  if (capturedDate > today) rejectRows([{ field: 'capturedDate', message: `取得日 ${capturedDate} が今日 ${today} より後です` }])
  rejectRows(findOtbRowErrors(input.rows, capturedDate, hotel.totalRooms))

  const captured = toDate(capturedDate)
  // 「データ無し」（null）の行は書かない。0室として残すと、本当に0室だった日として予測が学ぶ（P2-3）
  const present = input.rows.filter((row): row is typeof row & { roomsBooked: number } => row.roomsBooked != null)
  const keyed = present.map((row) => {
    const stayDate = toDate(row.stayDate)
    return { stayDate, daysBefore: Math.round((stayDate.getTime() - captured.getTime()) / DAY_MS), roomsBooked: row.roomsBooked }
  })
  // 受信日時は「その時点の予約数」の時点。過去の取得日で送り直した分は、その日にする（P2-5）。
  // 今の時刻にすると、取得が止まっていても「今日取得した」に見え、古いデータを今の値として使ってしまう
  const capturedAt = otbCapturedAt(capturedDate, today, new Date())
  return commitImport({
    hotel,
    dryRun: input.dryRun,
    dates: present.map((r) => r.stayDate),
    extra: { capturedDate, skippedNoData: input.rows.length - present.length },
    existing: await countExistingCurvePoints(db, hotel.id, keyed),
    write: (writeTx) => upsertCurvePoints(writeTx, hotel, keyed, () => capturedAt),
    tx,
  })
}

type CurvePoint = { stayDate: Date; daysBefore: number; roomsBooked: number }

const SQL_CHUNK_SIZE = 500

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

const curveStayDate = (date: Date) => date.toISOString().slice(0, 10)
// timestamp without time zone には UTC の壁時計を入れる約束。raw SQL では JS の Date がDBのタイムゾーンでずれるため、
// タイムゾーンを持たない UTC の文字列にしてから入れる
const curveCapturedAt = (date: Date) => date.toISOString().slice(0, -1)

// 予約明細から作ると1回に数万点になるため、1行ずつの upsert や巨大な OR 条件ではトランザクションの制限時間に間に合わない。
// PostgreSQL の複合 IN / INSERT ... ON CONFLICT を500行ごとに使い、同じユニークキーで同じ結果を一括で書く。
async function countExistingCurvePoints(db: Prisma.TransactionClient | typeof prisma, hotelId: string, points: CurvePoint[]): Promise<number> {
  let count = 0
  for (const part of chunks(points, SQL_CHUNK_SIZE)) {
    const keys = Prisma.join(part.map((p) => Prisma.sql`(${curveStayDate(p.stayDate)}::date, ${p.daysBefore})`))
    const rows = await db.$queryRaw<{ count: number }[]>`
      SELECT COUNT(*)::int AS count
      FROM "BookingCurveData"
      WHERE "hotelId" = ${hotelId}
        AND ("stayDate", "daysBefore") IN (${keys})
    `
    count += rows[0]?.count ?? 0
  }
  return count
}

async function upsertCurvePoints(
  tx: Prisma.TransactionClient,
  hotel: ImportHotel,
  points: CurvePoint[],
  capturedAtOf: (p: CurvePoint) => Date
) {
  for (const part of chunks(points, SQL_CHUNK_SIZE)) {
    const values = Prisma.join(part.map((p) => Prisma.sql`(
      ${randomUUID()}, ${hotel.tenantId}, ${hotel.id}, ${curveStayDate(p.stayDate)}::date,
      ${p.daysBefore}, ${p.roomsBooked}, ${curveCapturedAt(capturedAtOf(p))}::timestamp
    )`))
    await tx.$executeRaw`
      INSERT INTO "BookingCurveData" ("id", "tenantId", "hotelId", "stayDate", "daysBefore", "roomsBooked", "capturedAt")
      VALUES ${values}
      ON CONFLICT ("hotelId", "stayDate", "daysBefore")
      DO UPDATE SET "roomsBooked" = EXCLUDED."roomsBooked", "capturedAt" = EXCLUDED."capturedAt"
    `
  }
}

// ======================================
// 過去の予約積上（ブッキングカーブ）の一括取り込み（D-13 — 立ち上げ）
// ======================================
//
// 導入時に、PMS・サイトコントローラーに残っている過去の予約の推移（宿泊日 × 残日数 → 予約室数）をまとめて入れる。
// 毎日の OTB の取り込みでは過去にさかのぼれないため、これが無いとピックアップ型（dayPattern.ts）・前年ペース（pace.ts）・
// 似た日の予測が、取り込みを始めてから1年たつまで働かない。
// 1行は「宿泊日・残日数（または取得日）・予約室数」。取得した時点（capturedAt）は宿泊日 − 残日数にする（取り込んだ時刻にはしない —
// 予約の取り込みが止まっていないかの判定を、過去の取り込みでごまかさないため）。

export function findBookingCurveRowErrors(rows: ImportBookingCurveInput['rows'], totalRooms: number, today: string): RowError[] {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    if (row.daysBefore != null && row.capturedDate) {
      errors.add(index, 'daysBefore', '残日数と取得日はどちらか一方だけを入れてください')
      return
    }
    const daysBefore = curveDaysBefore(row)
    if (daysBefore == null) {
      errors.add(index, 'daysBefore', '残日数か取得日のどちらかを入れてください')
      return
    }
    if (daysBefore < 0) errors.add(index, 'capturedDate', `取得日 ${row.capturedDate} が宿泊日 ${row.stayDate} より後です`)
    if (daysBefore > MAX_CURVE_DAYS_BEFORE) errors.add(index, 'daysBefore', `残日数は ${MAX_CURVE_DAYS_BEFORE} 日までです`)
    if (daysBefore >= 0) {
      const capturedDate = new Date(toDate(row.stayDate).getTime() - daysBefore * DAY_MS).toISOString().slice(0, 10)
      if (capturedDate > today) {
        if (row.capturedDate) errors.add(index, 'capturedDate', `取得日 ${row.capturedDate} が今日 ${today} より後です`)
        else errors.add(index, 'daysBefore', `残日数 ${daysBefore} では取得日が ${capturedDate} になり、今日 ${today} より後です`)
      }
    }
    errors.duplicate(index, 'stayDate', `${row.stayDate}:${daysBefore}`, `宿泊日 ${row.stayDate}・残日数 ${daysBefore}`)
    if (row.roomsBooked != null && row.roomsBooked > totalRooms) {
      errors.add(index, 'roomsBooked', `予約室数 ${row.roomsBooked} がホテルの客室数 ${totalRooms} を超えています`)
    }
  })
  return errors.list
}

export const MAX_CURVE_DAYS_BEFORE = 540

function curveDaysBefore(row: ImportBookingCurveInput['rows'][number]): number | null {
  if (row.daysBefore != null) return row.daysBefore
  if (!row.capturedDate) return null
  return Math.round((toDate(row.stayDate).getTime() - toDate(row.capturedDate).getTime()) / DAY_MS)
}

export async function importBookingCurveService(input: ImportBookingCurveInput): Promise<ImportSummary> {
  if (input.dryRun) return importBookingCurveWithTx(input)
  return prisma.$transaction((tx) => importBookingCurveWithTx(input, tx), { timeout: IMPORT_TX_TIMEOUT_MS })
}

async function importBookingCurveWithTx(input: ImportBookingCurveInput, tx?: Prisma.TransactionClient): Promise<ImportSummary> {
  const hotel = await loadImportHotel(input.hotelId)
  const today = todayJst().toISOString().slice(0, 10)
  rejectRows(findBookingCurveRowErrors(input.rows, hotel.totalRooms, today))
  const points = input.rows.map((row) => ({
    stayDate: toDate(row.stayDate),
    daysBefore: curveDaysBefore(row) as number,
    roomsBooked: row.roomsBooked,
  }))

  if (tx) await lockBookingCurveImport(tx, hotel.id)
  const db = tx ?? prisma
  return commitImport({
    hotel,
    dryRun: input.dryRun,
    dates: input.rows.map((r) => r.stayDate),
    existing: await countExistingCurvePoints(db, hotel.id, points),
    write: (writeTx) => upsertCurvePoints(writeTx, hotel, points, (p) => new Date(p.stayDate.getTime() - p.daysBefore * DAY_MS)),
    tx,
  })
}

// ======================================
// 予約明細から作る（D-13 — 過去の予約の推移を入れる推奨の方法）
// ======================================

export function findReservationRowErrors(rows: ImportReservationsInput['rows'], totalRooms: number, today: string): RowError[] {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    if (row.bookedDate > row.checkInDate) errors.add(index, 'bookedDate', `予約日 ${row.bookedDate} がチェックイン日 ${row.checkInDate} より後です`)
    if (row.cancelledDate && row.cancelledDate < row.bookedDate) errors.add(index, 'cancelledDate', `取消日 ${row.cancelledDate} が予約日より前です`)
    // 明細は取り出した日までの記録なので、先の日付の予約・取消は日付の取り違え（未来の時点の予約数を作らない — P0-3）
    if (row.bookedDate > today) errors.add(index, 'bookedDate', `予約日 ${row.bookedDate} が今日 ${today} より後です`)
    if (row.cancelledDate && row.cancelledDate > today) errors.add(index, 'cancelledDate', `取消日 ${row.cancelledDate} が今日 ${today} より後です`)
    if (row.rooms > totalRooms) errors.add(index, 'rooms', `室数 ${row.rooms} がホテルの客室数 ${totalRooms} を超えています`)
  })
  return errors.list
}

/** 予約番号で更新するとき（upsert）の検証。全行に予約番号が要り、同じ番号は1行だけ */
export function findUpsertRowErrors(rows: ImportReservationsInput['rows']): RowError[] {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    if (!row.reservationCode) {
      errors.add(index, 'reservationCode', '予約番号で更新する取り込みでは、全行に予約番号が要ります')
      return
    }
    errors.duplicate(index, 'reservationCode', row.reservationCode, `予約番号 ${row.reservationCode}`)
  })
  return errors.list
}

type ReservationInputRow = ImportReservationsInput['rows'][number]

const RESERVATION_SELECT = {
  id: true,
  reservationCode: true,
  bookedDate: true,
  checkInDate: true,
  nights: true,
  rooms: true,
  guests: true,
  revenue: true,
  channel: true,
  cancelledDate: true,
  roomTypeCode: true,
  roomTypeId: true,
  segment: true,
  individualConfirmed: true,
  groupType: true,
  groupCode: true,
  usage: true,
  noShow: true,
  market: true,
  source: true,
  region: true,
} as const

const iso = (d: Date) => d.toISOString().slice(0, 10)


export async function importReservationsService(input: ImportReservationsInput, options: { transaction?: Prisma.TransactionClient; capturedAt?: Date } = {}): Promise<
  ImportSummary & { reservations: number; outOfRange: number; updatedReservations: number; unknownRoomTypeCodes: string[] }
> {
  if (!options.transaction && !input.dryRun) {
    return prisma.$transaction(transaction => importReservationsService(input, { ...options, transaction }), { timeout: IMPORT_TX_TIMEOUT_MS })
  }
  const tx = options.transaction
  const db = tx ?? prisma
  const hotel = await loadImportHotel(input.hotelId, db)
  if (tx && !input.dryRun) await lockBookingCurveImport(tx, input.hotelId)
  const today = (options.capturedAt ? new Date(options.capturedAt.getTime() + 9 * 3600_000) : todayJst()).toISOString().slice(0, 10)
  if (!options.capturedAt && !input.dryRun && await db.reservationCapture.findFirst({ where: { hotelId: input.hotelId, status: 'APPLIED' }, select: { id: true } })) {
    throw new ConflictError('日次履歴の取得開始後は、予約履歴の送信APIを使用してください')
  }
  const upsert = input.mode === 'upsert'
  rejectRows([
    ...findReservationRowErrors(input.rows, hotel.totalRooms, today),
    ...(upsert ? findUpsertRowErrors(input.rows) : []),
  ])
  // 宿泊日の範囲のどの泊にもかからない明細は保存しない。送り直しでは範囲にかかる明細しか消さないため、
  // 保存すると送るたびに重複する（全期間の明細を月ごとに送る使い方で起きる — はいむるぶし導入計画 P0-4）
  const inRange = input.rows.filter((r) => overlapsStayRange(r, input.stayFrom, input.stayTo))

  // 予約番号で更新するときは、同じ番号の既存の明細（宿泊日が動いていても）を更新し、送らなかった明細は残す。
  // 予約の推移は、残る明細と送った明細を合わせて作り直す。
  // 範囲の外へ泊が動いた予約（送った行は範囲外）も番号で照合し、範囲内に残った古い明細を新しい内容で置き換える
  const codes = upsert ? input.rows.map((r) => r.reservationCode as string) : []
  const sameCode = codes.length > 0
    ? await db.reservation.findMany({ where: { hotelId: hotel.id, reservationCode: { in: codes } }, select: RESERVATION_SELECT })
    : []
  const codeSet = new Set(codes)
  // 毎日の全件取得（capturedAt つきの replace）では、範囲より前に到着した予約は送られなくても残す。
  // PMS の出力が到着日で絞られていると、滞在中の予約が抜けて届き、消すと実績の室数・室料が減る
  const sentCodes = upsert ? codeSet : new Set(input.rows.map((r) => r.reservationCode))
  const kept = upsert || options.capturedAt ? (await findOverlappingReservations(db, hotel.id, input.stayFrom, input.stayTo)).filter(
    (r) => upsert ? !r.reservationCode || !sentCodes.has(r.reservationCode) : arrivedBeforeRange(r, input.stayFrom) && !sentCodes.has(r.reservationCode!)
  ) : []
  const curveRows = [
    ...kept.map((r) => ({
      bookedDate: iso(r.bookedDate),
      checkInDate: iso(r.checkInDate),
      nights: r.nights,
      rooms: r.rooms,
      cancelledDate: r.cancelledDate ? iso(r.cancelledDate) : null,
      usage: r.usage,
    })),
    ...inRange,
  ].filter((r) => countsAsSold(r, hotel.compCountsAsSold))

  // batch で「対象期間に予約が無い」ことを明示したときは、0室の推移を書いて古い点を消せるようにする。
  // 行があるのに範囲外・集計対象外で1点も作れない入力は、従来どおり誤りとして止める
  const curve = curveRows.length > 0 || input.rows.length === 0 ? reservationsToCurve(curveRows, input.stayFrom, input.stayTo, today) : []
  if (curve.length === 0 && !options.capturedAt) rejectRows([{ field: 'stayFrom', message: '指定した宿泊日の範囲に、作れる予約の推移がありません（予約日が宿泊日より後の明細しかない）' }])
  // 毎日の取得では、過剰予約（一時的なものを含む）は実際に起きたこととして受け取る。
  // 1泊の過剰予約で全予約の取り込みを断ると、その日が範囲から外れるまで毎晩止まる。手での取り込みは重複の誤りとして止める
  const overCapacityDates = [...new Set(curve.filter((p) => p.roomsBooked > hotel.totalRooms).map((p) => p.stayDate))]
  const over = curve.find((p) => p.roomsBooked > hotel.totalRooms)
  if (over && options.capturedAt) {
    logger.warn({ hotelId: hotel.id, totalRooms: hotel.totalRooms, dates: overCapacityDates.slice(0, 20), count: overCapacityDates.length }, '客室数を超える予約のある宿泊日を取り込みます（過剰予約か、客室数の登録を確かめてください）')
  } else if (over) {
    rejectRows([{ field: 'rows', message: `宿泊日 ${over.stayDate} の${over.daysBefore}日前の予約が ${over.roomsBooked} 室で、客室数を超えます（重複した明細が無いか確かめてください）` }])
  }

  // 部屋タイプのコードを部屋タイプに結びつける。登録の無いコードはコードだけ残し、結果で知らせる
  const roomTypes = await db.roomType.findMany({ where: { hotelId: hotel.id }, select: { id: true, code: true } })
  const roomTypeIdOf = new Map(roomTypes.map((t) => [t.code.toUpperCase(), t.id]))
  const unknownRoomTypeCodes = [
    ...new Set(inRange.map((r) => r.roomTypeCode?.toUpperCase()).filter((c): c is string => !!c && !roomTypeIdOf.has(c))),
  ].slice(0, 20)

  // Daily captures preserve what was actually observed. Never rebuild earlier captures from today's changed reservations.
  const points = options.capturedAt
    ? Array.from({ length: Math.round((Date.parse(input.stayTo) - Date.parse(input.stayFrom)) / DAY_MS) + 1 }, (_, i) => {
        const stayDate = new Date(Date.parse(input.stayFrom) + i * DAY_MS)
        const daysBefore = Math.round((stayDate.getTime() - Date.parse(today)) / DAY_MS)
        return { stayDate, daysBefore, roomsBooked: curve.find((p) => p.stayDate === iso(stayDate) && p.daysBefore === daysBefore)?.roomsBooked ?? 0 }
      }).filter((p) => p.daysBefore >= 0)
    : curve.map((p) => ({ stayDate: toDate(p.stayDate), daysBefore: p.daysBefore, roomsBooked: p.roomsBooked }))
  const updatedReservations = new Set(sameCode.map((r) => r.reservationCode)).size
  return commitImport({
    hotel,
    transaction: options.transaction,
    dryRun: input.dryRun,
    dates: curve.map((p) => p.stayDate),
    extra: { reservations: inRange.length, outOfRange: input.rows.length - inRange.length, updatedReservations, unknownRoomTypeCodes },
    existing: points.length === 0 ? 0 : await countExistingCurvePoints(db, hotel.id, points),
    write: async (writeTx) => {
      await deleteFutureCurvePoints(writeTx, hotel, input.stayFrom, input.stayTo, today)
      await upsertCurvePoints(writeTx, hotel, points, (p) => options.capturedAt ?? new Date(p.stayDate.getTime() - p.daysBefore * DAY_MS))
      const data = (r: ReservationInputRow) => ({ ...reservationData(hotel, r, roomTypeIdOf), ...(options.capturedAt ? { updatedAt: options.capturedAt } : {}) })
      if (!upsert) {
        await replaceReservations(writeTx, hotel, input, inRange.map(data), new Set(kept.map((r) => r.id)))
        return
      }
      await upsertReservations(writeTx, hotel, input.rows, inRange, sameCode, data)
    },
    tx,
  })
}


type ExistingReservation = Prisma.ReservationGetPayload<{ select: typeof RESERVATION_SELECT }>
type ReservationData = ReturnType<typeof reservationData>

const sameDate = (a: Date | null, b: Date | null) => (a == null && b == null) || (a != null && b != null && a.getTime() === b.getTime())

/** 毎日の upsert では大半の明細が変わらないため、変わった行だけ更新する */
function reservationChanged(existing: ExistingReservation, next: ReservationData): boolean {
  return !sameDate(existing.bookedDate, next.bookedDate)
    || !sameDate(existing.checkInDate, next.checkInDate)
    || !sameDate(existing.cancelledDate, next.cancelledDate)
    || existing.nights !== next.nights
    || existing.rooms !== next.rooms
    || existing.guests !== next.guests
    || existing.revenue !== next.revenue
    || existing.channel !== next.channel
    || existing.roomTypeCode !== next.roomTypeCode
    || existing.roomTypeId !== next.roomTypeId
    || existing.segment !== next.segment
    || existing.individualConfirmed !== next.individualConfirmed
    || existing.groupType !== next.groupType
    || existing.groupCode !== next.groupCode
    || existing.usage !== next.usage
    || existing.noShow !== next.noShow
    || existing.market !== next.market
    || existing.source !== next.source
    || existing.region !== next.region
}


/**
 * 既存行をトランザクション内でロックして読み直す。
 * 取り込み開始時に読んだ行が、そのあと別の取り込みで変わっていても、最新の内容と送られた行を比べるため。
 */
async function lockExistingReservations(tx: Prisma.TransactionClient, hotel: ImportHotel, ids: string[]): Promise<ExistingReservation[]> {
  const sortedIds = [...new Set(ids)].sort()
  if (sortedIds.length === 0) return []
  for (const part of chunks(sortedIds, SQL_CHUNK_SIZE)) {
    await tx.$queryRaw`
      SELECT "id"
      FROM "Reservation"
      WHERE "tenantId" = ${hotel.tenantId}
        AND "hotelId" = ${hotel.id}
        AND "id" IN (${Prisma.join(part)})
      FOR UPDATE
    `
  }
  return tx.reservation.findMany({
    where: { id: { in: sortedIds }, tenantId: hotel.tenantId, hotelId: hotel.id },
    select: RESERVATION_SELECT,
  })
}

/**
 * 予約番号の upsert をまとめる。
 * 新規は createMany、既存は内容が変わった行だけ更新し、重複して残っている行の削除は1回にまとめる。
 */
async function upsertReservations(
  tx: Prisma.TransactionClient,
  hotel: ImportHotel,
  rows: ReservationInputRow[],
  inRange: ReservationInputRow[],
  sameCode: ExistingReservation[],
  data: (r: ReservationInputRow) => ReservationData
) {
  const lockedRows = await lockExistingReservations(tx, hotel, sameCode.map((r) => r.id))
  const firstByCode = new Map<string, ExistingReservation>()
  const duplicateIds: string[] = []
  for (const r of lockedRows) {
    const code = r.reservationCode as string
    if (firstByCode.has(code)) duplicateIds.push(r.id)
    else firstByCode.set(code, r)
  }
  if (duplicateIds.length > 0) await tx.reservation.deleteMany({ where: { id: { in: duplicateIds }, hotelId: hotel.id, tenantId: hotel.tenantId } })

  const inRangeRows = new Set(inRange)
  const creates: ReservationData[] = []
  const updates: { id: string; data: ReservationData }[] = []
  for (const row of rows) {
    const next = data(row)
    const existing = firstByCode.get(row.reservationCode as string)
    if (existing) {
      if (reservationChanged(existing, next)) updates.push({ id: existing.id, data: next })
    } else if (inRangeRows.has(row)) {
      // 範囲の外の新しい予約は作らない（その範囲を送ったときに入る）
      creates.push(next)
    }
  }
  for (const update of updates) await tx.reservation.update({ where: { id: update.id, hotelId: hotel.id, tenantId: hotel.tenantId }, data: update.data })
  for (const part of chunks(creates, SQL_CHUNK_SIZE)) await tx.reservation.createMany({ data: part })

  // データが止まっていないかの判定は Reservation.updatedAt の最新値も見ている（dataFreshnessService）。
  // 変わった行・新しい行が無い日も、1行だけ触って「今日の取り込みが届いた」を残す。全行を書き直さないための心拍。
  if (updates.length === 0 && creates.length === 0) {
    const heartbeat = rows.map((row) => firstByCode.get(row.reservationCode as string)).find((r) => r != null)
    if (heartbeat) await tx.reservation.update({ where: { id: heartbeat.id, hotelId: hotel.id, tenantId: hotel.tenantId }, data: { reservationCode: heartbeat.reservationCode } })
  }
}

function reservationData(hotel: ImportHotel, r: ReservationInputRow, roomTypeIdOf: Map<string, string>) {
  return {
    tenantId: hotel.tenantId,
    hotelId: hotel.id,
    reservationCode: r.reservationCode ?? null,
    bookedDate: toDate(r.bookedDate),
    checkInDate: toDate(r.checkInDate),
    nights: r.nights,
    rooms: r.rooms,
    guests: r.guests ?? null,
    revenue: r.revenue ?? null,
    channel: r.channel ?? null,
    cancelledDate: r.cancelledDate ? toDate(r.cancelledDate) : null,
    roomTypeCode: r.roomTypeCode ?? null,
    roomTypeId: r.roomTypeCode ? (roomTypeIdOf.get(r.roomTypeCode.toUpperCase()) ?? null) : null,
    segment: r.segment ?? 'INDIVIDUAL',
    individualConfirmed: r.segment === 'INDIVIDUAL',
    groupType: r.groupType ?? null,
    groupCode: r.groupCode ?? null,
    usage: r.usage ?? 'SALE',
    noShow: r.noShow ?? false,
    market: r.market ?? null,
    source: r.source ?? null,
    region: r.region ?? null,
  }
}

/** 宿泊日の範囲のどれかの泊にかかる明細（泊数は最大60泊） */
/** 宿泊日の範囲より前に到着した、予約番号のある明細か（番号が無いと、送られた明細と同じ予約か見分けられない） */
function arrivedBeforeRange(r: { reservationCode: string | null; checkInDate: Date }, stayFrom: string): boolean {
  return r.reservationCode != null && r.checkInDate.getTime() < toDate(stayFrom).getTime()
}

async function findOverlappingReservations(
  db: Prisma.TransactionClient | typeof prisma,
  hotelId: string,
  stayFrom: string,
  stayTo: string
) {
  const from = toDate(stayFrom)
  const to = toDate(stayTo)
  const candidates = await db.reservation.findMany({
    where: { hotelId, checkInDate: { lte: to, gte: new Date(from.getTime() - 60 * DAY_MS) } },
    select: RESERVATION_SELECT,
  })
  return candidates.filter((r) => r.checkInDate.getTime() + (r.nights - 1) * DAY_MS >= from.getTime())
}

/**
 * 宿泊日の範囲で、時点（宿泊日 − 残日数）が今日より後の点を消す。
 * P0-3 を直す前の取り込みで作られた点で、今の予約数が最終結果として残っている。正しい取り込みでは作られない
 */
async function deleteFutureCurvePoints(tx: Prisma.TransactionClient, hotel: ImportHotel, stayFrom: string, stayTo: string, today: string) {
  const limit = toDate(today).getTime()
  const rows = await tx.bookingCurveData.findMany({
    where: { hotelId: hotel.id, stayDate: { gte: toDate(stayFrom), lte: toDate(stayTo) } },
    select: { id: true, stayDate: true, daysBefore: true },
  })
  const future = rows.filter((r) => r.stayDate.getTime() - r.daysBefore * DAY_MS > limit).map((r) => r.id)
  if (future.length > 0) await tx.bookingCurveData.deleteMany({ where: { id: { in: future } } })
}

/**
 * 明細そのものも保存する（予約動向・利用人数別の集計 — D-13）。宿泊日の範囲にかかる既存の明細を消してから入れ直す
 * （取り込みは「その範囲の泊にかかる予約をすべて含める」約束なので、入れ替えで同じ結果になる）
 */
async function replaceReservations(
  tx: Prisma.TransactionClient,
  hotel: ImportHotel,
  input: ImportReservationsInput,
  data: Prisma.ReservationCreateManyInput[],
  keepIds: Set<string>
) {
  const overlapping = (await findOverlappingReservations(tx, hotel.id, input.stayFrom, input.stayTo)).map((r) => r.id).filter((id) => !keepIds.has(id))
  if (overlapping.length > 0) await tx.reservation.deleteMany({ where: { id: { in: overlapping } } })
  if (data.length > 0) await tx.reservation.createMany({ data })
}
