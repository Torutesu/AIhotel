import { prisma } from '../lib/prisma.js'
import { commitImport, loadImportHotel, rejectRows, RowErrors, toDate, type ImportSummary, type RowError } from './imports/importKit.js'
import type { ImportDailyDataInput } from '../lib/validators.js'
import { loadRoomClosures, sellableRooms } from './capacity.js'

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
export function findImportRowErrors(rows: ImportDailyDataInput['rows'], totalRooms: number): RowError[] {
  const errors = new RowErrors()
  rows.forEach((row, index) => {
    errors.duplicate(index, 'date', row.date, `日付 ${row.date}`)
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

export type ImportDailyDataResult = ImportSummary

export async function importDailyDataService(input: ImportDailyDataInput): Promise<ImportDailyDataResult> {
  const hotel = await loadImportHotel(input.hotelId)
  rejectRows(findImportRowErrors(input.rows, hotel.totalRooms))

  const dates = input.rows.map((row) => toDate(row.date))
  // 販売可能室数を送らなかった日は、販売停止の登録から決める
  const sorted = [...dates].sort((a, b) => a.getTime() - b.getTime())
  const closures = await loadRoomClosures(hotel.id, sorted[0], sorted[sorted.length - 1])
  return commitImport({
    hotel,
    dryRun: input.dryRun,
    dates: input.rows.map((row) => row.date),
    existing: await prisma.dailyData.count({ where: { hotelId: hotel.id, date: { in: dates } } }),
    write: async (tx) => {
      for (const [index, row] of input.rows.entries()) {
        const availableRooms = row.availableRooms ?? sellableRooms(hotel.totalRooms, closures, dates[index])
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
    },
  })
}
