"use client"

// 口コミ評価点の取り込み（F-ANA-04 / R-4-4 / POST /imports/review-scores）。
// 自動収集（Phase 4）ではなく、OTA の画面で見た評価点などを月ごとに入れる。

import { CsvImportCard } from "@/components/settings/csv-import-card"
import { api } from "@/lib/api"
import { parseReviewScoresCsv, REVIEW_SCORES_CSV_TEMPLATE } from "@/lib/review-scores-csv"

export function ReviewScoresImportSection() {
  return (
    <CsvImportCard
      title="口コミ評価点の取り込み"
      description={
        <>
          取得元ごとの評価点と口コミ件数を CSV で取り込みます。取得日は月ごとの観測値として扱い、月初にそろえます。
          同じ月・取得元の評価点は上書きされます。
        </>
      }
      templateFileName="口コミ評価点テンプレート.csv"
      template={REVIEW_SCORES_CSV_TEMPLATE}
      maxRows={1000}
      parse={parseReviewScoresCsv}
      submit={(hotelId, rows, dryRun) => api.importReviewScores(hotelId, rows, dryRun)}
    />
  )
}
