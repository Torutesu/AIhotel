// 部屋タイプ別の日次実績 CSV の読み込み（R-4-4）。
// 1行目は見出し。列の順番は問わず、英語名と日本語名のどちらでもよい。
// date と roomTypeCode だけが必須列で、料金ランク・人数別料金・販売室数・室料売上のどれか1つは値が要る。
// 新規行に販売室数・室料売上のどちらも無いかは、既存の値を見る backend が判定する。
// 任意列そのものが無ければ既存の値を残し、列があって空欄なら null（消す）として送る。

import { normalizeDate, parseNumber, readCsvTable, type CsvParseError } from "@/lib/csv"
import type { DailyRoomDataImportRow } from "@/lib/api/types"

export type { CsvParseError } from "@/lib/csv"
export type DailyRoomDataCsvRow = DailyRoomDataImportRow

export const DAILY_ROOM_DATA_CSV_TEMPLATE =
  "日付,部屋タイプコード,料金ランク,1名料金,2名料金,3名料金,販売室数,室料売上\n" +
  "2026-09-01,STD,12,20000,,,30,600000\n" +
  "2026-09-01,TWIN,15,,36000,,20,300000\n"

type ColumnKey = keyof Required<DailyRoomDataImportRow>
const COLUMN_ALIASES: Record<ColumnKey, string[]> = {
  date: ["date", "日付"],
  roomTypeCode: ["roomtypecode", "部屋タイプコード", "部屋タイプ"],
  priceRank: ["pricerank", "料金ランク"],
  price1P: ["price1p", "1名料金"],
  price2P: ["price2p", "2名料金"],
  price3P: ["price3p", "3名料金"],
  soldRooms: ["soldrooms", "販売室数"],
  revenue: ["revenue", "室料売上"],
}

function optionalNumber(cells: string[], index: number): { present: boolean; value: number | null } {
  // 行が列より短く終わった場合は「列が無い」として既存値を残す。末尾のカンマまで書いた空欄だけを null（消す）にする
  if (index < 0 || index >= cells.length) return { present: false, value: null }
  return { present: true, value: parseNumber(cells[index]) }
}

export function parseDailyRoomDataCsv(text: string): { rows: DailyRoomDataCsvRow[]; errors: CsvParseError[] } {
  const table = readCsvTable(text, COLUMN_ALIASES, ["date", "roomTypeCode"])
  if (table.errors.length > 0) return { rows: [], errors: table.errors }

  const { index } = table
  const errors: CsvParseError[] = []
  const rows: DailyRoomDataCsvRow[] = []
  for (const { line, cells } of table.lines) {
    const date = normalizeDate(cells[index.date] ?? "")
    const roomTypeCode = (cells[index.roomTypeCode] ?? "").trim()
    const priceRank = optionalNumber(cells, index.priceRank)
    const price1P = optionalNumber(cells, index.price1P)
    const price2P = optionalNumber(cells, index.price2P)
    const price3P = optionalNumber(cells, index.price3P)
    const soldRooms = optionalNumber(cells, index.soldRooms)
    const revenue = optionalNumber(cells, index.revenue)

    const problems: string[] = []
    if (!date) problems.push("日付は YYYY-MM-DD または YYYY/M/D 形式で入力してください")
    if (!roomTypeCode) problems.push("部屋タイプコードを入力してください")

    const numbers = [
      ["料金ランク", priceRank],
      ["1名料金", price1P],
      ["2名料金", price2P],
      ["3名料金", price3P],
      ["販売室数", soldRooms],
      ["室料売上", revenue],
    ] as const
    for (const [label, parsed] of numbers) {
      if (parsed.present && parsed.value !== null) {
        if (Number.isNaN(parsed.value) || parsed.value < 0) problems.push(`${label}は0以上の数値で入力してください`)
        else if (label !== "室料売上" && !Number.isInteger(parsed.value)) problems.push(`${label}は整数で入力してください`)
      }
    }
    // 列があって空欄なら「消す」修正なので、値が無くても列そのものは実績項目として扱う。
    // 新規行として実績が足りるかは、保存済みの値を見られる backend 側で判定する
    if (![priceRank, price1P, price2P, price3P, soldRooms, revenue].some((parsed) => parsed.present)) {
      problems.push("料金ランク・人数別料金・販売室数・室料売上のどれか1つは入力してください")
    }
    if (priceRank.present && priceRank.value !== null && !Number.isNaN(priceRank.value) && priceRank.value < 1) {
      problems.push("料金ランクは1以上で入力してください")
    }

    if (problems.length > 0) {
      errors.push({ line, message: problems.join("／") })
      continue
    }
    rows.push({
      date: date!,
      roomTypeCode,
      ...(priceRank.present ? { priceRank: priceRank.value } : {}),
      ...(price1P.present ? { price1P: price1P.value } : {}),
      ...(price2P.present ? { price2P: price2P.value } : {}),
      ...(price3P.present ? { price3P: price3P.value } : {}),
      ...(soldRooms.present ? { soldRooms: soldRooms.value } : {}),
      ...(revenue.present ? { revenue: revenue.value } : {}),
    })
  }
  return { rows, errors }
}
