import type { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { todayJst } from '../lib/date.js'
import { commitImport, loadImportHotel, rejectRows, RowErrors, toDate, type ImportSummary, type RowError } from './imports/importKit.js'
import type { ImportDailyDataInput, ImportDailyRoomDataInput, ImportOtaChannelDataInput } from '../lib/validators.js'
import { loadRoomClosures, sellableRooms, type ClosureSpan } from './capacity.js'
import { channelLookup, lockSalesChannels } from './salesChannelService.js'
import { NotFoundError } from '../middlewares/errorHandler.js'

// 日次実績の取り込み（#82）。PMS 連携（Phase 4、#6 / #18）ができるまでのつなぎ。
//
// PMS の出力形式ではなく、本システムの日次実績の形式（日付・販売室数・室料売上・宿泊人数）で受け取る。
// 稼働率・ADR・RevPAR はホテルの客室数から算出し、利用者に入力させない（計算の食い違いを防ぐ）。
//
// 全行を検証してから1トランザクションで upsert する。1行でも不正なら何も書き込まず、
// 行番号つきのエラーを返す（一部だけ取り込まれた状態を作らない — 流れは imports/importKit.ts の共通部品）。

export interface DailyRowMetrics {
  occupancy: number | null
  adr: number | null
  revPar: number | null
}

/**
 * 販売室数・室料売上・販売可能室数から KPI を算出する（純関数）。
 * 稼働率と RevPAR は販売可能室数で割る（A-03。OCC × ADR では出さない）。販売可能室数が0の日（休館）は null（A-10。表示は「-」）
 */
export function computeDailyMetrics(soldRooms: number, totalRevenue: number, availableRooms: number): DailyRowMetrics {
  return {
    occupancy: availableRooms > 0 ? Math.round((soldRooms / availableRooms) * 1000) / 1000 : null,
    adr: soldRooms > 0 ? Math.round(totalRevenue / soldRooms) : null,
    revPar: availableRooms > 0 ? Math.round(totalRevenue / availableRooms) : null,
  }
}

/**
 * スキーマでは表せない行の検証（純関数）。field は "rows.<index>.<項目>"（validate() と同じ形）
 */
export function findImportRowErrors(rows: ImportDailyDataInput['rows'], totalRooms: number, today: string): RowError[] {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    errors.duplicate(index, 'date', row.date, `日付 ${row.date}`)
    if (row.date > today) errors.add(index, 'date', `日付 ${row.date} は今日 ${today} より後です（実績は今日まで）`)
    if (row.soldRooms > totalRooms) {
      errors.add(index, 'soldRooms', `販売室数 ${row.soldRooms} がホテルの客室数 ${totalRooms} を超えています`)
    }
    if (row.soldRooms === 0 && row.totalRevenue > 0) errors.add(index, 'totalRevenue', '販売室数が0なのに室料売上があります')
    if (row.availableRooms != null && row.availableRooms > totalRooms) {
      errors.add(index, 'availableRooms', `販売可能室数 ${row.availableRooms} がホテルの客室数 ${totalRooms} を超えています`)
    }
  })
  return errors.list
}

/** 実際に保存する販売可能室数で、販売室数が物理的に説明できない行を弾く */
export function findImportAvailabilityErrors(rows: ImportDailyDataInput['rows'], availableRooms: number[]): RowError[] {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    const available = availableRooms[index]
    if (available !== undefined && row.soldRooms > available) {
      errors.add(index, 'soldRooms', `販売室数 ${row.soldRooms} が販売可能室数 ${available} を超えています`)
    }
  })
  return errors.list
}

export type ImportDailyDataResult = ImportSummary

async function lockDailyDataImport(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('daily-data-import'), hashtext(${hotelId}))`
}

/** 客室数の変更と同じホテル行ロックを取り、書き込み時点の客室数を返す */
async function lockHotelCapacityRow(tx: Prisma.TransactionClient, hotelId: string): Promise<number> {
  const rows = await tx.$queryRaw<Array<{ totalRooms: number }>>`
    SELECT "totalRooms" FROM "Hotel" WHERE "id" = ${hotelId} AND "isActive" = true FOR UPDATE
  `
  const hotel = rows[0]
  if (!hotel) throw new NotFoundError('ホテル')
  return hotel.totalRooms
}

export async function importDailyDataService(input: ImportDailyDataInput): Promise<ImportDailyDataResult> {
  const hotel = await loadImportHotel(input.hotelId)
  const today = todayJst().toISOString().slice(0, 10)
  rejectRows(findImportRowErrors(input.rows, hotel.totalRooms, today))

  const dates = input.rows.map((row) => toDate(row.date))
  // 販売可能室数を送らなかった日は、販売停止の登録から決める
  const sorted = [...dates].sort((a, b) => a.getTime() - b.getTime())
  const closures = await loadRoomClosures(hotel.id, sorted[0], sorted[sorted.length - 1])
  const availableRoomsByRow = input.rows.map((row, index) => row.availableRooms ?? sellableRooms(hotel.totalRooms, closures, dates[index]))
  rejectRows(findImportAvailabilityErrors(input.rows, availableRoomsByRow))
  return commitImport({
    hotel,
    dryRun: input.dryRun,
    dates: input.rows.map((row) => row.date),
    existing: await prisma.dailyData.count({ where: { hotelId: hotel.id, date: { in: dates } } }),
    write: async (tx) => {
      // 販売停止の登録と同じ鍵を先に取り、その変更がコミットされてから上限を読み直す。
      // 取り込み開始前に読んだ販売停止のまま書くと、並行して増えた停止を見ずに100%超の実績を保存できる
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-closure-write'), hashtext(${hotel.id}))`
      // 同じホテルの日次実績取り込みを直列化し、件数の確認もロックの内側でやり直す。
      // ロック待ちの間に同じ日付が作られると、待つ前に読んだ件数では作成・更新の内訳が実際の upsert とずれる
      await lockDailyDataImport(tx, hotel.id)
      const lockedTotalRooms = await lockHotelCapacityRow(tx, hotel.id)
      rejectRows(findImportRowErrors(input.rows, lockedTotalRooms, today))
      const lockedClosures = await loadRoomClosures(hotel.id, sorted[0], sorted[sorted.length - 1], tx)
      const lockedAvailableRoomsByRow = input.rows.map((row, index) => row.availableRooms ?? sellableRooms(lockedTotalRooms, lockedClosures, dates[index]))
      rejectRows(findImportAvailabilityErrors(input.rows, lockedAvailableRoomsByRow))
      const existing = await tx.dailyData.count({ where: { hotelId: hotel.id, date: { in: dates } } })
      for (const [index, row] of input.rows.entries()) {
        const availableRooms = lockedAvailableRoomsByRow[index]
        const values = {
          soldRooms: row.soldRooms,
          totalRevenue: row.totalRevenue,
          guests: row.guests ?? null,
          availableRooms,
          ...computeDailyMetrics(row.soldRooms, row.totalRevenue, availableRooms),
        }
        await tx.dailyData.upsert({
          where: { hotelId_date: { hotelId: hotel.id, date: dates[index] } },
          // イベント情報・メモなどの手入力項目は上書きしない
          update: values,
          create: { hotelId: hotel.id, tenantId: hotel.tenantId, date: dates[index], ...values },
        })
      }
      return { existing }
    },
  })
}

type DailyRoomImportRow = ImportDailyRoomDataInput['rows'][number]
type RoomTypeForImport = { id: string; code: string; count: number }
type DailyRoomImportValues = {
  priceRank?: number | null
  price1P?: number | null
  price2P?: number | null
  price3P?: number | null
  soldRooms?: number | null
  revenue?: number | null
}

/**
 * upsert に渡す変更項目。販売室数と室料売上は片方だけが送られたときも、既存値で補って2項目そろえて更新する。
 * この2項目は組合せに意味があるため、同時実行の取り込みで列ごとに継ぎ接ぎになる（例: 片方の取り込みが室数を消し、
 * もう片方が売上を消して両方 null になる）ことを防ぐ。同時実行時は2項目の組で後勝ちになる
 */
export function dailyRoomImportValues(
  row: DailyRoomImportRow,
  existing?: { soldRooms: number | null; revenue: number | null }
): DailyRoomImportValues {
  const values: DailyRoomImportValues = {
    ...(row.priceRank !== undefined ? { priceRank: row.priceRank } : {}),
    ...(row.price1P !== undefined ? { price1P: row.price1P } : {}),
    ...(row.price2P !== undefined ? { price2P: row.price2P } : {}),
    ...(row.price3P !== undefined ? { price3P: row.price3P } : {}),
  }
  if (row.soldRooms !== undefined || row.revenue !== undefined) {
    values.soldRooms = row.soldRooms !== undefined ? row.soldRooms : existing?.soldRooms ?? null
    values.revenue = row.revenue !== undefined ? row.revenue : existing?.revenue ?? null
  }
  return values
}

/**
 * 部屋タイプ別日次実績の検証。部屋タイプの存在と室数は DB の値で見るため、サービスから呼ぶ
 */
export function findDailyRoomImportRowErrors(
  rows: ImportDailyRoomDataInput['rows'],
  totalRooms: number,
  roomTypes: RoomTypeForImport[],
  today: string,
  capacity?: {
    typeAvailableOf: (roomType: RoomTypeForImport, date: Date) => number
    totalAvailableOf: (date: Date) => number
  }
): RowError[] {
  const errors = new RowErrors()
  const roomTypeByCode = new Map(roomTypes.map((roomType) => [roomType.code.toUpperCase(), roomType]))
  const soldRoomsByDate = new Map<string, { total: number; firstIndex: number }>()

  rows.forEach((row, index) => {
    const code = row.roomTypeCode.toUpperCase()
    errors.duplicate(index, 'roomTypeCode', `${row.date}:${code}`, `日付 ${row.date}・部屋タイプ ${row.roomTypeCode}`, 'date-room-type')
    if (row.date > today) errors.add(index, 'date', `日付 ${row.date} は今日 ${today} より後です（実績は今日まで）`)
    const roomType = roomTypeByCode.get(code)
    if (!roomType) {
      errors.add(index, 'roomTypeCode', `部屋タイプのコード ${row.roomTypeCode} は登録されていません`)
    } else if (row.soldRooms != null) {
      const available = capacity?.typeAvailableOf(roomType, toDate(row.date)) ?? roomType.count
      if (row.soldRooms > available) {
        errors.add(index, 'soldRooms', available === roomType.count
          ? `販売室数 ${row.soldRooms} が部屋タイプ ${roomType.code} の室数 ${roomType.count} を超えています`
          : `販売室数 ${row.soldRooms} が部屋タイプ ${roomType.code} の販売可能室数 ${available} を超えています`)
      }
    }
    if (row.soldRooms === 0 && row.revenue != null && row.revenue > 0) {
      errors.add(index, 'revenue', '販売室数が0なのに室料売上があります')
    }
    if (row.soldRooms != null) {
      const current = soldRoomsByDate.get(row.date) ?? { total: 0, firstIndex: index }
      current.total += row.soldRooms
      soldRoomsByDate.set(row.date, current)
    }
  })

  for (const [date, total] of soldRoomsByDate) {
    const available = capacity?.totalAvailableOf(toDate(date)) ?? totalRooms
    if (total.total > available) {
      errors.add(total.firstIndex, 'soldRooms', available === totalRooms
        ? `日付 ${date} の販売室数の合計 ${total.total} がホテルの客室数 ${totalRooms} を超えています`
        : `日付 ${date} の販売室数の合計 ${total.total} が販売可能室数 ${available} を超えています`)
    }
  }
  return errors.list
}

export type ImportDailyRoomDataResult = ImportSummary & { roomTypes: number }

type ExistingDailyRoomImportRow = {
  roomTypeId: string
  soldRooms: number | null
  revenue: number | null
  dailyData: { date: Date }
}
type DailyImportParent = { date: Date; availableRooms: number | null }
type PlannedDailyRoomImportRow = { row: DailyRoomImportRow; index: number; date: Date; roomTypeId: string }

const dailyRoomKeyOf = (date: Date, roomTypeId: string) => `${date.toISOString().slice(0, 10)}:${roomTypeId}`

/** 親の日次実績に保存された販売可能室数を優先し、無ければ販売停止の登録から決める */
function totalAvailableRoomsOf(parents: DailyImportParent[], closures: ClosureSpan[], totalRooms: number) {
  const parentAvailableByDate = new Map(
    parents.filter((parent) => parent.availableRooms != null).map((parent) => [parent.date.getTime(), parent.availableRooms as number])
  )
  return (date: Date) => parentAvailableByDate.get(date.getTime()) ?? sellableRooms(totalRooms, closures, date)
}

/** 部屋タイプと保存済み実績を同じ時点の値として検証し、書き込み対象へ正規化する */
function planDailyRoomImport(params: {
  inputRows: ImportDailyRoomDataInput['rows']
  roomTypes: RoomTypeForImport[]
  existingRows: ExistingDailyRoomImportRow[]
  parents: DailyImportParent[]
  closures: ClosureSpan[]
  totalRooms: number
  today: string
}): {
  errors: RowError[]
  rows: PlannedDailyRoomImportRow[]
  existingByKey: Map<string, ExistingDailyRoomImportRow>
  existingCount: number
} {
  const { inputRows, roomTypes, existingRows, parents, closures, totalRooms, today } = params
  // 部屋タイプ別の上限は、そのタイプに明示された停止だけを引く。ホテル全体の停止はどのタイプか分からないため、
  // タイプ別には配らず、日付の合計の上限にだけ入れる
  const totalAvailableOf = totalAvailableRoomsOf(parents, closures, totalRooms)
  const typeAvailableOf = (roomType: RoomTypeForImport, date: Date) => {
    const t = date.getTime()
    const closed = closures
      .filter((closure) => closure.roomTypeId === roomType.id && closure.startDate.getTime() <= t && t <= closure.endDate.getTime())
      .reduce((sum, closure) => sum + closure.rooms, 0)
    return Math.max(0, roomType.count - closed)
  }
  const capacity = { typeAvailableOf, totalAvailableOf }
  const errors = findDailyRoomImportRowErrors(inputRows, totalRooms, roomTypes, today, capacity)
  const roomTypeByCode = new Map(roomTypes.map((roomType) => [roomType.code.toUpperCase(), roomType]))
  const rows = inputRows.map((row, index) => ({
    row,
    index,
    date: toDate(row.date),
    roomTypeId: roomTypeByCode.get(row.roomTypeCode.toUpperCase())?.id as string,
  }))

  // optional 項目の「送らなければ残す」を決めるため、同じキーの既存の値を読む。
  // 室数の上限は部屋タイプごとではなく日付の合計で見るので、対象日の保存済みの行はほかの部屋タイプも読む
  const existingByKey = new Map(
    existingRows.map((existing) => [dailyRoomKeyOf(existing.dailyData.date, existing.roomTypeId), existing])
  )

  // optional 項目は「送らなければ残す」ため、送った値だけでなく保存後の組合せでも矛盾を見る。
  // 例: 既存が soldRooms=10/revenue=100000 のとき soldRooms=0 だけを直すと、0室なのに売上が残る
  const mergedErrors = new RowErrors()
  for (const { row, index, date, roomTypeId } of rows) {
    const existing = existingByKey.get(dailyRoomKeyOf(date, roomTypeId))
    const soldRooms = row.soldRooms !== undefined ? row.soldRooms : existing?.soldRooms
    const revenue = row.revenue !== undefined ? row.revenue : existing?.revenue
    if (soldRooms == null && revenue == null) {
      mergedErrors.add(index, 'soldRooms', '販売室数・室料売上のどちらかは入力してください')
    }
    if (soldRooms === 0 && revenue != null && revenue > 0) {
      mergedErrors.add(index, 'revenue', '販売室数が0なのに室料売上があります')
    }
  }
  // 既存の値に今回の差分を足した、取り込み後の日付ごとの合計で確かめる。
  // 1部屋タイプだけの修正でも、保存済みのほかの部屋タイプを数え漏らさないようにする
  const soldByDate = new Map<string, number>()
  for (const existing of existingRows) {
    const dateKey = existing.dailyData.date.toISOString().slice(0, 10)
    soldByDate.set(dateKey, (soldByDate.get(dateKey) ?? 0) + (existing.soldRooms ?? 0))
  }
  for (const { row, date, roomTypeId } of rows) {
    const key = dailyRoomKeyOf(date, roomTypeId)
    const beforeRooms = existingByKey.get(key)?.soldRooms ?? null
    const afterRooms = row.soldRooms !== undefined ? row.soldRooms : beforeRooms
    const dateKey = date.toISOString().slice(0, 10)
    soldByDate.set(dateKey, (soldByDate.get(dateKey) ?? 0) + (afterRooms ?? 0) - (beforeRooms ?? 0))
  }
  for (const [date, total] of soldByDate) {
    const available = totalAvailableOf(toDate(date))
    if (total > available) {
      const first = rows.find((r) => r.row.date === date)
      if (first) {
        mergedErrors.add(first.index, 'soldRooms', available === totalRooms
          ? `日付 ${date} の販売室数の合計 ${total} がホテルの客室数 ${totalRooms} を超えています`
          : `日付 ${date} の販売室数の合計 ${total} が販売可能室数 ${available} を超えています`)
      }
    }
  }

  return {
    errors: [...errors, ...mergedErrors.list],
    rows,
    existingByKey,
    existingCount: rows.filter(({ date, roomTypeId }) => existingByKey.has(dailyRoomKeyOf(date, roomTypeId))).length,
  }
}

async function loadDailyRoomImportPlan(
  db: Prisma.TransactionClient | typeof prisma,
  hotel: { id: string; tenantId: string; totalRooms: number },
  input: ImportDailyRoomDataInput,
  today: string
) {
  const inputDates = [...new Set(input.rows.map((row) => toDate(row.date)))]
  const sortedDates = [...inputDates].sort((a, b) => a.getTime() - b.getTime())
  const [roomTypes, existingRows, parents, closures] = await Promise.all([
    db.roomType.findMany({
      where: { tenantId: hotel.tenantId, hotelId: hotel.id },
      select: { id: true, code: true, count: true },
    }),
    db.dailyRoomData.findMany({
      where: {
        tenantId: hotel.tenantId,
        dailyData: { hotelId: hotel.id, date: { in: inputDates } },
      },
      select: { roomTypeId: true, soldRooms: true, revenue: true, dailyData: { select: { date: true } } },
    }),
    db.dailyData.findMany({
      where: { tenantId: hotel.tenantId, hotelId: hotel.id, date: { in: inputDates } },
      select: { date: true, availableRooms: true },
    }),
    loadRoomClosures(hotel.id, sortedDates[0], sortedDates[sortedDates.length - 1], db),
  ])
  return planDailyRoomImport({ inputRows: input.rows, roomTypes, existingRows, parents, closures, totalRooms: hotel.totalRooms, today })
}

/** 同じホテルの部屋タイプ別実績取り込みを直列化する鍵 */
async function lockDailyRoomImport(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  // 上限の入力（部屋タイプ室数・販売停止・親実績の販売可能室数）を書く処理と同じ鍵を、
  // 常にこの順で取る。個別の鍵だけだと、マスタ更新と並行した取り込みが古い上限で検証する
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-type-create'), hashtext(${hotelId}))`
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-closure-write'), hashtext(${hotelId}))`
  await lockDailyDataImport(tx, hotelId)
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('daily-room-data-write'), hashtext(${hotelId}))`
}

/**
 * 部屋タイプ別の日次実績を取り込む（R-4-4）。
 * 親の日次実績（DailyData）が無い日は、実績値を入れずに親行だけ作る（部屋タイプの行の外部キー用）。
 * 既存の日次実績・イベント情報・メモは上書きしない。optional の項目は、送らなければ既存の値を残し、null を送れば消す
 */
export async function importDailyRoomDataService(input: ImportDailyRoomDataInput): Promise<ImportDailyRoomDataResult> {
  const hotel = await loadImportHotel(input.hotelId)
  const today = todayJst().toISOString().slice(0, 10)
  const preliminary = await loadDailyRoomImportPlan(prisma, hotel, input, today)
  rejectRows(preliminary.errors)

  return commitImport({
    hotel,
    dryRun: input.dryRun,
    dates: input.rows.map((row) => row.date),
    extra: { roomTypes: new Set(input.rows.map((row) => row.roomTypeCode.toUpperCase())).size },
    existing: preliminary.existingCount,
    write: async (tx) => {
      // 検証で読んだ部屋タイプ・既存実績が書き込みまでに変わらないように、同じホテルの取り込みを直列化する
      await lockDailyRoomImport(tx, hotel.id)
      const lockedTotalRooms = await lockHotelCapacityRow(tx, hotel.id)
      const lockedPlan = await loadDailyRoomImportPlan(tx, { ...hotel, totalRooms: lockedTotalRooms }, input, today)
      rejectRows(lockedPlan.errors)
      for (const { row, date, roomTypeId } of lockedPlan.rows) {
        const dailyData = await tx.dailyData.upsert({
          where: { hotelId_date: { hotelId: hotel.id, date } },
          // 実績の合計・イベント情報・メモはここでは上書きしない（部屋タイプの内訳だけを取り込む）
          update: {},
          create: { tenantId: hotel.tenantId, hotelId: hotel.id, date },
        })
        const values = dailyRoomImportValues(row, lockedPlan.existingByKey.get(dailyRoomKeyOf(date, roomTypeId)))
        await tx.dailyRoomData.upsert({
          where: { dailyDataId_roomTypeId: { dailyDataId: dailyData.id, roomTypeId } },
          update: values,
          create: { tenantId: hotel.tenantId, dailyDataId: dailyData.id, roomTypeId, ...values },
        })
      }
      return { existing: lockedPlan.existingCount }
    },
  })
}

type OtaChannelImportRow = ImportOtaChannelDataInput['rows'][number]
type OtaChannelImportValues = {
  roomsSold?: number | null
  revenue?: number | null
  adr?: number | null
  campaignFlag?: boolean
}

/**
 * チャネル別実績の更新値（純関数）。販売室数・室料売上は片方だけの修正でも、
 * もう片方を既存の値で埋めて2項目そろえて書く。同時に2つの取り込みが走っても、
 * 片方だけ新しい値・片方だけ古い値という列の継ぎ接ぎを作らない（組単位の last-writer-wins）。
 * ADR は入力させず、保存する販売室数・室料売上から出す（手入力との食い違いを防ぐ）
 */
export function otaChannelImportValues(
  row: OtaChannelImportRow,
  existing?: { roomsSold: number | null; revenue: number | null }
): OtaChannelImportValues {
  const values: OtaChannelImportValues = {
    ...(row.campaignFlag !== undefined ? { campaignFlag: row.campaignFlag } : {}),
  }
  if (row.roomsSold !== undefined || row.revenue !== undefined) {
    values.roomsSold = row.roomsSold !== undefined ? row.roomsSold : existing?.roomsSold ?? null
    values.revenue = row.revenue !== undefined ? row.revenue : existing?.revenue ?? null
    values.adr = values.roomsSold != null && values.roomsSold > 0 && values.revenue != null ? Math.round(values.revenue / values.roomsSold) : null
  }
  return values
}

type OtaChannelMaster = { code: string; name: string; category: string | null; commissionRate: number | null }
type ExistingOtaChannelRow = { date: Date; channel: string; roomsSold: number | null; revenue: number | null }
type PlannedOtaChannelRow = { row: OtaChannelImportRow; index: number; date: Date; channel: string }
type OtaChannelImportHotel = { id: string; tenantId: string; totalRooms: number }

const otaChannelKeyOf = (date: Date, channel: string) => `${date.toISOString().slice(0, 10)}:${channel}`

/** マスタと保存済み実績を同じ時点の値として検証し、書き込み対象へ正規化する */
function planOtaChannelImport(params: {
  inputRows: ImportOtaChannelDataInput['rows']
  masters: OtaChannelMaster[]
  existingRows: ExistingOtaChannelRow[]
  parents: DailyImportParent[]
  closures: ClosureSpan[]
  totalRooms: number
  today: string
}): {
  errors: RowError[]
  rows: PlannedOtaChannelRow[]
  existingByKey: Map<string, ExistingOtaChannelRow>
  existingCount: number
} {
  const { inputRows, masters, existingRows, parents, closures, totalRooms, today } = params
  const rows: PlannedOtaChannelRow[] = []
  const existingByKey = new Map(existingRows.map((existing) => [otaChannelKeyOf(existing.date, existing.channel), existing]))
  if (masters.length === 0) {
    return {
      errors: [{ field: 'rows', message: '販売チャネルのマスタを登録してから取り込んでください' }],
      rows,
      existingByKey,
      existingCount: 0,
    }
  }

  const lookup = channelLookup(masters)
  const aliases = new Set<string>()
  for (const existing of existingRows) {
    const master = lookup(existing.channel)
    if (master && master.code !== existing.channel) aliases.add(otaChannelKeyOf(existing.date, master.code))
  }
  const errors = new RowErrors()
  inputRows.forEach((row, index) => {
    if (row.date > today) errors.add(index, 'date', `日付 ${row.date} は今日 ${today} より後です（実績は今日まで）`)
    const master = lookup(row.channel)
    if (!master) {
      errors.add(index, 'channel', `販売チャネルのマスタに「${row.channel}」がありません。設定タブで登録するか、登録済みのコード・表示名に直してください`)
      return
    }
    const date = toDate(row.date)
    if (aliases.has(otaChannelKeyOf(date, master.code))) {
      errors.add(index, 'channel', '同日・同チャネルの実績が別表記で登録されています。二重計上を防ぐため、既存データの照合が必要です')
      return
    }
    errors.duplicate(index, 'channel', `${row.date}:${master.code}`, `日付 ${row.date}・チャネル「${master.code}」`, 'date-channel')
    rows.push({ row, index, date, channel: master.code })
  })

  const mergedErrors = new RowErrors()
  for (const { row, index, date, channel } of rows) {
    const existing = existingByKey.get(otaChannelKeyOf(date, channel))
    if (row.roomsSold === undefined && row.revenue === undefined && row.campaignFlag === undefined) {
      mergedErrors.add(index, 'roomsSold', '販売室数・室料売上・販促フラグのどれかは入力してください')
      continue
    }
    const roomsSold = row.roomsSold !== undefined ? row.roomsSold : existing?.roomsSold
    const revenue = row.revenue !== undefined ? row.revenue : existing?.revenue
    if (roomsSold == null && revenue == null) {
      mergedErrors.add(index, 'roomsSold', '販売室数・室料売上のどちらかは入力してください')
    }
    if (roomsSold != null && roomsSold > totalRooms) {
      mergedErrors.add(index, 'roomsSold', `販売室数 ${roomsSold} がホテルの客室数 ${totalRooms} を超えています`)
    }
    if (roomsSold === 0 && revenue != null && revenue > 0) {
      mergedErrors.add(index, 'revenue', '販売室数が0なのに室料売上があります')
    }
  }

  // 既存の値に今回の差分を足した、取り込み後の日付ごとの合計で確かめる。
  // 1チャネルだけの修正でも、保存済みのほかのチャネルを数え漏らさないようにする
  const roomsByDate = new Map<string, number>()
  for (const existing of existingRows) {
    const date = existing.date.toISOString().slice(0, 10)
    roomsByDate.set(date, (roomsByDate.get(date) ?? 0) + (existing.roomsSold ?? 0))
  }
  for (const { row, date, channel } of rows) {
    const key = otaChannelKeyOf(date, channel)
    const beforeRooms = existingByKey.get(key)?.roomsSold ?? null
    const afterRooms = row.roomsSold !== undefined ? row.roomsSold : beforeRooms
    const dateKey = date.toISOString().slice(0, 10)
    roomsByDate.set(dateKey, (roomsByDate.get(dateKey) ?? 0) + (afterRooms ?? 0) - (beforeRooms ?? 0))
  }
  const totalAvailableOf = totalAvailableRoomsOf(parents, closures, totalRooms)
  for (const [date, total] of roomsByDate) {
    const available = totalAvailableOf(toDate(date))
    if (total > available) {
      const first = rows.find((r) => r.row.date === date)
      if (first) {
        mergedErrors.add(first.index, 'roomsSold', available === totalRooms
          ? `日付 ${date} の販売室数の合計 ${total} がホテルの客室数 ${totalRooms} を超えています`
          : `日付 ${date} の販売室数の合計 ${total} が販売可能室数 ${available} を超えています`)
      }
    }
  }

  return {
    errors: [...errors.list, ...mergedErrors.list],
    rows,
    existingByKey,
    existingCount: rows.filter(({ date, channel }) => existingByKey.has(otaChannelKeyOf(date, channel))).length,
  }
}

async function loadOtaChannelImportPlan(
  db: Prisma.TransactionClient | typeof prisma,
  hotel: OtaChannelImportHotel,
  input: ImportOtaChannelDataInput,
  today: string
) {
  const inputDates = [...new Set(input.rows.map((row) => toDate(row.date)))]
  const sortedDates = [...inputDates].sort((a, b) => a.getTime() - b.getTime())
  const [masters, existingRows, parents, closures] = await Promise.all([
    db.salesChannel.findMany({
      where: { hotelId: hotel.id, tenantId: hotel.tenantId },
      select: { code: true, name: true, category: true, commissionRate: true },
    }),
    db.otaChannelData.findMany({
      where: {
        tenantId: hotel.tenantId,
        hotelId: hotel.id,
        date: { in: inputDates },
      },
      select: { date: true, channel: true, roomsSold: true, revenue: true },
    }),
    db.dailyData.findMany({
      where: { tenantId: hotel.tenantId, hotelId: hotel.id, date: { in: inputDates } },
      select: { date: true, availableRooms: true },
    }),
    loadRoomClosures(hotel.id, sortedDates[0], sortedDates[sortedDates.length - 1], db),
  ])
  return planOtaChannelImport({ inputRows: input.rows, masters, existingRows, parents, closures, totalRooms: hotel.totalRooms, today })
}

/** 同じホテルのチャネル別実績取り込みを直列化する鍵 */
async function lockOtaChannelImport(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  // 日付ごとの上限は親実績の販売可能室数と販売停止から決まるため、
  // その書き込み側と同じ鍵を取り込み側の鍵より先に取る
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('room-closure-write'), hashtext(${hotelId}))`
  await lockDailyDataImport(tx, hotelId)
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('ota-channel-data-write'), hashtext(${hotelId}))`
}

/**
 * チャネル別の日次実績の取り込み（R-4-4）。1行は「宿泊日 × チャネル」。
 * チャネルは販売チャネルのマスタのコード・表示名のどちらでも受け付け、コードに正規化して保存する。
 * optional な実績項目は送らなければ既存値を残し、null を送れば消す。
 * 新しい行は販売室数・室料売上のどちらかが要る（実績の無い行だけがあると、分析が予約明細への補完を止めるため）。
 * 既存の実績がある行は販促フラグだけの修正も送れる。
 */
export async function importOtaChannelDataService(input: ImportOtaChannelDataInput): Promise<ImportSummary> {
  const hotel = await loadImportHotel(input.hotelId)
  const today = todayJst().toISOString().slice(0, 10)
  const preliminary = await loadOtaChannelImportPlan(prisma, hotel, input, today)
  rejectRows(preliminary.errors)

  return commitImport({
    hotel,
    dryRun: input.dryRun,
    dates: input.rows.map((row) => row.date),
    existing: preliminary.existingCount,
    write: async (tx) => {
      // 検証で読んだマスタ・既存実績が書き込みまでに変わらないように、同じホテルの取り込みを直列化する
      await lockOtaChannelImport(tx, hotel.id)
      await lockSalesChannels(tx, hotel.id)
      const lockedTotalRooms = await lockHotelCapacityRow(tx, hotel.id)
      const lockedPlan = await loadOtaChannelImportPlan(tx, { ...hotel, totalRooms: lockedTotalRooms }, input, today)
      rejectRows(lockedPlan.errors)
      for (const { row, date, channel } of lockedPlan.rows) {
        const values = otaChannelImportValues(row, lockedPlan.existingByKey.get(otaChannelKeyOf(date, channel)))
        await tx.otaChannelData.upsert({
          where: { hotelId_date_channel: { hotelId: hotel.id, date, channel } },
          update: values,
          create: { hotelId: hotel.id, tenantId: hotel.tenantId, date, channel, ...values },
        })
      }
      return { existing: lockedPlan.existingCount }
    },
  })
}
