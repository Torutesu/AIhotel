import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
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
async function lockBookingCurveImport(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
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
    existing: await db.bookingCurveData.count({
      where: { hotelId: hotel.id, OR: keyed.map((k) => ({ stayDate: k.stayDate, daysBefore: k.daysBefore })) },
    }),
    write: (writeTx) => upsertCurvePoints(writeTx, hotel, keyed, () => capturedAt),
    tx,
  })
}

type CurvePoint = { stayDate: Date; daysBefore: number; roomsBooked: number }

async function upsertCurvePoints(
  tx: Prisma.TransactionClient,
  hotel: ImportHotel,
  points: CurvePoint[],
  capturedAtOf: (p: CurvePoint) => Date
) {
  for (const k of points) {
    const capturedAt = capturedAtOf(k)
    await tx.bookingCurveData.upsert({
      where: { hotelId_stayDate_daysBefore: { hotelId: hotel.id, stayDate: k.stayDate, daysBefore: k.daysBefore } },
      update: { roomsBooked: k.roomsBooked, capturedAt },
      create: { tenantId: hotel.tenantId, hotelId: hotel.id, stayDate: k.stayDate, daysBefore: k.daysBefore, roomsBooked: k.roomsBooked, capturedAt },
    })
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

export function findBookingCurveRowErrors(rows: ImportBookingCurveInput['rows'], totalRooms: number): RowError[] {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    const daysBefore = curveDaysBefore(row)
    if (daysBefore == null) {
      errors.add(index, 'daysBefore', '残日数か取得日のどちらかを入れてください')
      return
    }
    if (daysBefore < 0) errors.add(index, 'capturedDate', `取得日 ${row.capturedDate} が宿泊日 ${row.stayDate} より後です`)
    if (daysBefore > MAX_CURVE_DAYS_BEFORE) errors.add(index, 'daysBefore', `残日数は ${MAX_CURVE_DAYS_BEFORE} 日までです`)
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
  rejectRows(findBookingCurveRowErrors(input.rows, hotel.totalRooms))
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
    existing: await db.bookingCurveData.count({
      where: { hotelId: hotel.id, OR: points.map((p) => ({ stayDate: p.stayDate, daysBefore: p.daysBefore })) },
    }),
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
  cancelledDate: true,
  usage: true,
} as const

const iso = (d: Date) => d.toISOString().slice(0, 10)

type ImportReservationsResult = ImportSummary & { reservations: number; outOfRange: number; updatedReservations: number; unknownRoomTypeCodes: string[] }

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
  const kept = upsert ? (await findOverlappingReservations(db, hotel.id, input.stayFrom, input.stayTo)).filter(
    (r) => !r.reservationCode || !codes.includes(r.reservationCode)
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

  const curve = curveRows.length === 0 ? [] : reservationsToCurve(curveRows, input.stayFrom, input.stayTo, today)
  if (curve.length === 0 && !options.capturedAt) rejectRows([{ field: 'stayFrom', message: '指定した宿泊日の範囲に、作れる予約の推移がありません（予約日が宿泊日より後の明細しかない）' }])
  const over = curve.find((p) => p.roomsBooked > hotel.totalRooms)
  if (over) {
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
    existing: points.length === 0 ? 0 : await db.bookingCurveData.count({
      where: { hotelId: hotel.id, OR: points.map((p) => ({ stayDate: p.stayDate, daysBefore: p.daysBefore })) },
    }),
    write: async (writeTx) => {
      await deleteFutureCurvePoints(writeTx, hotel, input.stayFrom, input.stayTo, today)
      await upsertCurvePoints(writeTx, hotel, points, (p) => options.capturedAt ?? new Date(p.stayDate.getTime() - p.daysBefore * DAY_MS))
      const data = (r: ReservationInputRow) => ({ ...reservationData(hotel, r, roomTypeIdOf), ...(options.capturedAt ? { updatedAt: options.capturedAt } : {}) })
      if (!upsert) {
        await replaceReservations(writeTx, hotel, input, inRange.map(data))
        return
      }
      const idsByCode = new Map<string, string[]>()
      for (const r of sameCode) idsByCode.set(r.reservationCode as string, [...(idsByCode.get(r.reservationCode as string) ?? []), r.id])
      const inRangeRows = new Set(inRange)
      for (const row of input.rows) {
        const [first, ...dupes] = idsByCode.get(row.reservationCode as string) ?? []
        if (dupes.length > 0) await writeTx.reservation.deleteMany({ where: { id: { in: dupes } } })
        if (first) await writeTx.reservation.update({ where: { id: first }, data: data(row) })
        // 範囲の外の新しい予約は作らない（その範囲を送ったときに入る）
        else if (inRangeRows.has(row)) await writeTx.reservation.create({ data: data(row) })
      }
    },
    tx,
  })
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
  data: Prisma.ReservationCreateManyInput[]
) {
  const overlapping = (await findOverlappingReservations(tx, hotel.id, input.stayFrom, input.stayTo)).map((r) => r.id)
  if (overlapping.length > 0) await tx.reservation.deleteMany({ where: { id: { in: overlapping } } })
  await tx.reservation.createMany({ data })
}
