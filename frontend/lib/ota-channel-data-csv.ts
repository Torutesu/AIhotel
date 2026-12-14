// チャネル別の日次実績 CSV の読み込み（R-4-4）。
// 1行は「宿泊日 × チャネル」。チャネルは販売チャネルのマスタのコードまたは表示名。
// 料金系の任意列は、列を作らなければ既存値を残し、列を作って末尾のカンマまで書いた空欄にすると消す。
// ADR は販売室数・室料売上から backend が出すので入力させない。

import { normalizeDate, parseNumber, readCsvTable, type CsvParseError } from "@/lib/csv"

export type { CsvParseError } from "@/lib/csv"

export interface OtaChannelDataCsvRow {
  date: string
  channel: string
  roomsSold?: number | null
  revenue?: number | null
  campaignFlag?: boolean
}

export const OTA_CHANNEL_DATA_CSV_TEMPLATE =
  "日付,チャネル,販売室数,室料売上,販促\n" +
  "2026-09-01,RAKUTEN,30,600000,1\n" +
  "2026-09-01,JALAN,20,380000,0\n"

const COLUMN_ALIASES: Record<keyof Required<OtaChannelDataCsvRow>, string[]> = {
  date: ["date", "日付"],
  channel: ["channel", "チャネル"],
  roomsSold: ["roomssold", "販売室数"],
  revenue: ["revenue", "室料売上"],
  campaignFlag: ["campaignflag", "販促"],
}

const TRUE_VALUES = new Set(["1", "true", "yes", "はい", "あり", "○", "〇", "参加"])
const FALSE_VALUES = new Set(["0", "false", "no", "いいえ", "なし", "不参加"])

function optionalNumber(cells: string[], index: number): { present: boolean; value: number | null } {
  // 行が列より短く終わった場合は「列が無い」として既存値を残す。末尾のカンマまで書いた空欄だけを null（消す）にする
  if (index < 0 || index >= cells.length) return { present: false, value: null }
  return { present: true, value: parseNumber(cells[index]) }
}

function optionalFlag(cells: string[], index: number): { present: boolean; value: boolean | null; invalid: boolean } {
  if (index < 0 || index >= cells.length) return { present: false, value: null, invalid: false }
  const raw = cells[index].trim().toLowerCase()
  // 実績だけの修正で販促を消さないよう、空欄は「送らない」。消すときは 0・いいえ を書く
  if (raw === "") return { present: false, value: null, invalid: false }
  if (TRUE_VALUES.has(raw)) return { present: true, value: true, invalid: false }
  if (FALSE_VALUES.has(raw)) return { present: true, value: false, invalid: false }
  return { present: false, value: null, invalid: true }
}

export function parseOtaChannelDataCsv(text: string): { rows: OtaChannelDataCsvRow[]; errors: CsvParseError[] } {
  const table = readCsvTable(text, COLUMN_ALIASES, ["date", "channel"])
  if (table.errors.length > 0) return { rows: [], errors: table.errors }

  const { index } = table
  const errors: CsvParseError[] = []
  const rows: OtaChannelDataCsvRow[] = []
  for (const { line, cells } of table.lines) {
    const date = normalizeDate(cells[index.date] ?? "")
    const channel = (cells[index.channel] ?? "").trim()
    const roomsSold = optionalNumber(cells, index.roomsSold)
    const revenue = optionalNumber(cells, index.revenue)
    const campaignFlag = optionalFlag(cells, index.campaignFlag)

    const problems: string[] = []
    if (!date) problems.push("日付は YYYY-MM-DD または YYYY/M/D 形式で入力してください")
    if (!channel) problems.push("チャネルを入力してください")
    if (roomsSold.present && roomsSold.value !== null && (Number.isNaN(roomsSold.value) || !Number.isInteger(roomsSold.value) || roomsSold.value < 0)) {
      problems.push("販売室数は0以上の整数で入力してください")
    }
    if (revenue.present && revenue.value !== null && (Number.isNaN(revenue.value) || revenue.value < 0)) {
      problems.push("室料売上は0以上の数値で入力してください")
    }
    if (campaignFlag.invalid) problems.push("販促は 1・0・はい・いいえ で入力してください")
    // 新規行として実績が足りるかは、保存済みの値を見られる backend 側で判定する
    if (![roomsSold, revenue].some((parsed) => parsed.present) && !campaignFlag.present) {
      problems.push("販売室数・室料売上・販促のどれか1つは入力してください")
    }
    if (problems.length > 0) {
      errors.push({ line, message: problems.join("／") })
      continue
    }
    rows.push({
      date: date!,
      channel,
      ...(roomsSold.present ? { roomsSold: roomsSold.value } : {}),
      ...(revenue.present ? { revenue: revenue.value } : {}),
      ...(campaignFlag.present ? { campaignFlag: campaignFlag.value! } : {}),
    })
  }
  return { rows, errors }
}
