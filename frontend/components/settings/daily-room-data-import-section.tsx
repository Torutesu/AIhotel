"use client"

// 部屋タイプ別の日次実績の取り込み（R-4-4 / POST /imports/daily-room-data）。
// 料金カレンダーの実績の型・部屋タイプ別の分析に使う内訳で、日次実績の合計とは別に取り込む。

import { CsvImportCard } from "@/components/settings/csv-import-card"
import { api } from "@/lib/api"
import { DAILY_ROOM_DATA_CSV_TEMPLATE, parseDailyRoomDataCsv } from "@/lib/daily-room-data-csv"

export function DailyRoomDataImportSection() {
  return (
    <CsvImportCard
      title="部屋タイプ別の実績の取り込み"
      description={
        <>
          日付 × 部屋タイプの料金ランク・人数別料金・販売室数・室料売上を CSV で取り込みます。
          同じ日付・部屋タイプの内訳は上書きされます。新規の行には販売室数・室料売上のどちらかが必要です。料金の列を作らなければ既存の値を残し、列を作って空欄にすると消えます。
        </>
      }
      templateFileName="部屋タイプ別実績テンプレート.csv"
      template={DAILY_ROOM_DATA_CSV_TEMPLATE}
      maxRows={1000}
      parse={parseDailyRoomDataCsv}
      submit={(hotelId, rows, dryRun) => api.importDailyRoomData(hotelId, rows, dryRun)}
    />
  )
}
