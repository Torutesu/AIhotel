"use client"

// チャネル別の日次実績の取り込み（R-4-4 / POST /imports/ota-channel-data）。
// 販売チャネルのマスタのコード・表示名を使い、分析タブのチャネル別の実データにする。

import { CsvImportCard } from "@/components/settings/csv-import-card"
import { useAuth } from "@/components/auth-provider"
import { api } from "@/lib/api"
import { OTA_CHANNEL_DATA_CSV_TEMPLATE, parseOtaChannelDataCsv } from "@/lib/ota-channel-data-csv"

export function OtaChannelDataImportSection() {
  const { hotel } = useAuth()
  return (
    <CsvImportCard
      title="チャネル別の実績の取り込み"
      description={
        <>
          OTA・直販などのチャネルごとの販売室数・室料売上を CSV で取り込みます。チャネルは「販売チャネル」に登録したコードまたは表示名を使ってください。
          同じ日付・チャネルは上書きし、送らなかった列は既存の値を残します。ADR は販売室数と室料売上から自動で計算します
          {hotel ? `（客室数 ${hotel.totalRooms.toLocaleString()}室を超える分け方は止まります）` : ""}。
        </>
      }
      templateFileName="チャネル別実績テンプレート.csv"
      template={OTA_CHANNEL_DATA_CSV_TEMPLATE}
      maxRows={5000}
      parse={parseOtaChannelDataCsv}
      submit={(hotelId, rows, dryRun) => api.importOtaChannelData(hotelId, rows, dryRun)}
    />
  )
}
