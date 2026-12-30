import { prisma } from '../lib/prisma.js'
import { createHash } from 'node:crypto'
import type { Prisma, ReservationCapture, ReservationSegment } from '@prisma/client'
import type { DgapNight, ImportReservationsInput } from '../lib/validators.js'
import { dgapPlan } from './dgapPolicy.js'
import { ApiError, ConflictError } from '../middlewares/errorHandler.js'
import { importReservationsService } from './otbImportService.js'

type Projection = ImportReservationsInput['rows'][number]
const iso = (d: Date) => d.toISOString().slice(0, 10)
const key = (code: string, stay: string) =>
  'dgap:' + createHash('sha256').update(JSON.stringify([code, stay])).digest('hex')

export function nightlyRoutes(tenantId: string, hotelId: string) {
  return dgapPlan(tenantId, hotelId)?.nightlyRoutes
}

function amounts(r: DgapNight, sign = 1) {
  return { rooms: sign * r.rooms, guests: sign * r.guests,
    roomRevenueNet: sign * r.roomRevenueNet, mealRevenueNet: sign * r.mealRevenueNet }
}

function difference(r: DgapNight, old: DgapNight) {
  return { rooms: r.rooms - old.rooms, guests: r.guests - old.guests,
    roomRevenueNet: r.roomRevenueNet - old.roomRevenueNet, mealRevenueNet: r.mealRevenueNet - old.mealRevenueNet }
}

export function postings(r: DgapNight, segment: ReservationSegment | null, old?: DgapNight, prior: ReservationSegment | null = null) {
  const dimension = (x: DgapNight, s: ReservationSegment | null) => ({
    roomTypeCode: x.roomTypeCode, reservationRoute: x.reservationRoute, segment: s,
  })
  const current = dimension(r, segment)
  if (!old) return [{ ...current, ...amounts(r) }]
  const previous = dimension(old, prior)
  if (r.operation === 'CANCEL') {
    const reverse = amounts(old, -1)
    if (old.roomTypeCode !== r.roomTypeCode || reverse.rooms !== r.rooms || reverse.guests !== r.guests ||
        reverse.roomRevenueNet !== r.roomRevenueNet || reverse.mealRevenueNet !== r.mealRevenueNet) {
      throw new ConflictError('取消と直前の宿泊日別残高が一致しません')
    }
    return [{ ...previous, ...reverse }]
  }
  if (old.roomTypeCode !== r.roomTypeCode || old.reservationRoute !== r.reservationRoute || segment !== prior) {
    return [{ ...previous, ...amounts(old, -1) }, { ...current, ...amounts(r) }]
  }
  const changes = difference(r, old)
  return Object.values(changes).some(Boolean) ? [{ ...current, ...changes }] : []
}

// Called inside the facility lock. A batch represents the final state of each changed night for one business day.
export async function applyDgapNights(tx: Prisma.TransactionClient, capture: ReservationCapture, rows: DgapNight[]) {
  const { tenantId, hotelId, runId, capturedAt } = capture
  const scope = { tenantId, hotelId }
  const { nightlyRoutes: routes, channelUsage } = dgapPlan(tenantId, hotelId) ?? {}
  if (!routes) throw new ConflictError('施設のDGAP日別連携が未設定です')
  const day = iso(new Date(+capturedAt + 9 * 3600000))
  const stayFrom = iso(capture.stayFrom), stayTo = iso(capture.stayTo)
  const types = new Set((await tx.roomType.findMany({ where: scope, select: { code: true } })).map(t => t.code))
  const grouped = new Map<string,DgapNight[]>()
  const newCodes = new Set<string>()
  const cancelledCodes = new Set<string>()
  for (const row of rows) {
    const id = key(row.reservationCode, row.stayDate)
    const nights = grouped.get(id) ?? []
    if (nights.length >= 2) throw new ConflictError('同じ予約・宿泊日に複数の変更があります')
    nights.push(row)
    grouped.set(id, nights)
    if (row.operation === 'NEW') newCodes.add(row.reservationCode)
    if (row.operation === 'CANCEL') cancelledCodes.add(row.reservationCode)
    if (!types.has(row.roomTypeCode) || row.stayDate < stayFrom || row.stayDate > stayTo ||
        row.recordedOn > day || row.recordedOn !== rows[0].recordedOn) {
      throw new ApiError(400, '施設の客室コード・宿泊期間・記録日を確認してください')
    }
  }
  const beforeCancel = new Map<string,DgapNight>()
  const finalRows: DgapNight[] = []
  for (const [id, nights] of grouped) {
    const cancel = nights.find(r => r.operation === 'CANCEL')
    const balance = nights.find(r => r.operation !== 'CANCEL')
    if (nights.length === 2) {
      if (!balance || !cancel || balance.operation === 'REINSTATE') throw new ConflictError('同じ宿泊日の増減が重複しています')
      postings(cancel, null, balance)
      beforeCancel.set(id, balance)
    }
    const code = nights[0].reservationCode
    if (cancelledCodes.has(code) && newCodes.has(code) && !(cancel && balance?.operation === 'NEW')) {
      throw new ConflictError('同日新規取消の対象泊が一致しません')
    }
    finalRows.push(cancel ?? nights[0])
  }
  const revisions: Prisma.DgapRevisionCreateManyInput[] = []
  const movements: Prisma.DgapMovementCreateManyInput[] = []
  const cancellations: Prisma.DgapCancellationCreateManyInput[] = []
  const projections: Projection[] = []
  // Limit query parameters and select only the latest version of each requested night.
  for (let offset = 0; offset < finalRows.length; offset += 1000) {
    const part = finalRows.slice(offset, offset + 1000)
    const history = await tx.dgapRevision.findMany({
      where: { ...scope, stayDate: { gte: capture.stayFrom, lte: capture.stayTo },
        reservationCode: { in: part.map(r => r.reservationCode) } },
      orderBy: { recordedOn: 'desc' }, distinct: ['reservationCode', 'stayDate'],
    })
    const latest = new Map(history.map(h => [key(h.reservationCode, iso(h.stayDate)), h]))
    for (const r of part) {
      const reservationCode = key(r.reservationCode, r.stayDate)
      const prev = latest.get(reservationCode)
      const old = prev?.snapshot as DgapNight | undefined
      const prior = prev?.projection as Projection | undefined
      const intermediate = beforeCancel.get(reservationCode)
      if (intermediate?.operation === 'NEW') {
        if (prev) throw new ConflictError('既存予約を同日新規として相殺できません')
        continue
      }
      if (!intermediate && prev && iso(prev.recordedOn) === r.recordedOn &&
          Object.keys({ ...old, ...r }).every(k => old?.[k as keyof DgapNight] === r[k as keyof DgapNight])) continue
      // Only an explicit, later reinstatement may reopen a cancelled night.
      const reopening = r.operation === 'REINSTATE'
      if ((r.operation === 'NEW') === Boolean(prev) || reopening !== (old?.operation === 'CANCEL') ||
          (prev && iso(prev.recordedOn) >= r.recordedOn)) {
        throw new ConflictError('過去の明細が不足、確定済み、または記録日の順序が不正です')
      }
      const balance = intermediate ?? r
      const segment = balance.reservationRoute.trim() && Object.hasOwn(routes, balance.reservationRoute) ? routes[balance.reservationRoute] : null
      if (balance.groupType && segment !== 'GROUP') throw new ApiError(400, '団体種別と予約経路が一致しません')
      const base = { ...scope, runId, reservationCode: r.reservationCode, stayDate: new Date(r.stayDate), recordedOn: new Date(r.recordedOn) }
      const legs = postings(balance, segment, reopening ? undefined : old, prior?.segment ?? null)
      if (intermediate) legs.push(...postings(r, segment, intermediate, segment))
      movements.push(...legs.map(m => ({ ...base, ...m })))
      const projection: Projection = r.operation === 'CANCEL' && !intermediate && prior ? { ...prior } : {
        reservationCode, bookedDate: prior?.bookedDate ?? r.bookedDate ?? r.recordedOn, checkInDate: r.stayDate,
        nights: 1, rooms: balance.rooms, guests: balance.guests, revenue: balance.roomRevenueNet,
        usage: balance.channelCode ? channelUsage?.[balance.channelCode.split('/')[0]] ?? 'SALE' : 'SALE',
        roomTypeCode: balance.roomTypeCode, channel: balance.channelCode ?? null, groupType: balance.groupType ?? null,
        cancelledDate: null, ...(segment ? { segment } : {}),
      }
      if (r.operation === 'CANCEL' && prior && old) {
        projection.cancelledDate = r.recordedOn
        const last = intermediate ?? old
        cancellations.push({ ...base, bookedDate: new Date(prior.bookedDate), roomTypeCode: last.roomTypeCode,
          reservationRoute: last.reservationRoute, segment: projection.segment ?? null, ...amounts(last) })
      }
      projections.push(projection)
      revisions.push({ ...base, operation: r.operation, capturedAt, snapshot: r, projection })
    }
  }
  // Do not regenerate unchanged nights or interpret a missing row as a cancellation.
  // 変更0件の営業日でも、現在の予約をその取得時点の推移として残す。残さないと
  // 変化の無い期間だけ残日数の観測が抜け、予約データが止まっているように見える
  await importReservationsService({ hotelId, mode: 'upsert', stayFrom, stayTo, rows: projections }, { transaction: tx, capturedAt })
  if (revisions.length) await tx.dgapRevision.createMany({ data: revisions })
  if (movements.length) await tx.dgapMovement.createMany({ data: movements })
  if (cancellations.length) await tx.dgapCancellation.createMany({ data: cancellations })
  return { changedNights: projections.length, movements: movements.length, cancellations: cancellations.length }
}

// Only signed movements contribute to RM. Cancellations are an independent, positive analysis series.
export async function dgapDailyRm(hotelId: string, recordedOn: string) {
  const hotel = await prisma.hotel.findFirstOrThrow({ where: { id: hotelId, isActive: true }, select: { tenantId: true } })
  const where = { hotelId, tenantId: hotel.tenantId, recordedOn: new Date(recordedOn) }
  const by = ['stayDate', 'roomTypeCode', 'segment'] as const
  const sums = { rooms: true, guests: true, roomRevenueNet: true, mealRevenueNet: true } as const
  const orderBy = [{ stayDate: 'asc' as const }, { roomTypeCode: 'asc' as const }, { segment: 'asc' as const }]
  const [movements, cancellations] = await prisma.$transaction([
    prisma.dgapMovement.groupBy({ by: [...by], where, _sum: sums, orderBy }),
    prisma.dgapCancellation.groupBy({ by: [...by], where, _sum: sums, orderBy }),
  ], { isolationLevel: 'RepeatableRead' })
  const present = ({ stayDate, roomTypeCode, segment, _sum }: typeof movements[number]) => ({
    stayDate: iso(stayDate), roomTypeCode, segment, rooms: _sum.rooms, guests: _sum.guests,
    roomRevenueNet: String(_sum.roomRevenueNet), mealRevenueNet: String(_sum.mealRevenueNet),
  })
  return { hotelId, recordedOn, movements: movements.map(present), cancellations: cancellations.map(present) }
}
