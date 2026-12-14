// 口コミ評価点 CSV の読み込み（F-ANA-04 / R-4-4）。
// 1行目は見出し。列の順番は問わず、英語名（capturedDate, source, score, reviewCount）と
// 日本語名（取得日, 取得元, 評価点, 口コミ件数）のどちらでもよい。口コミ件数は任意。
// 取得日はその月の観測値として扱い、バックエンドで月初にそろえる。

import { normalizeDate, parseNumber, readCsvTable, type CsvParseError } from "@/lib/csv"

export type { CsvParseError } from "@/lib/csv"

export interface ReviewScoreCsvRow {
  capturedDate: string
  source: string
  score: number
  /** 列が無ければ付けない（既存の件数を残す）。列があって空欄なら null（件数を消す） */
  reviewCount?: number | null
}

export const REVIEW_SCORES_CSV_TEMPLATE = "取得日,取得元,評価点,口コミ件数\n2026-09-01,rakuten,4.2,120\n2026-09-01,google,4.05,80\n"

const COLUMN_ALIASES: Record<keyof ReviewScoreCsvRow, string[]> = {
  capturedDate: ["captureddate", "取得日"],
  source: ["source", "取得元"],
  score: ["score", "評価点"],
  reviewCount: ["reviewcount", "口コミ件数"],
}

export function parseReviewScoresCsv(text: string): { rows: ReviewScoreCsvRow[]; errors: CsvParseError[] } {
  const table = readCsvTable(text, COLUMN_ALIASES, ["capturedDate", "source", "score"])
  if (table.errors.length > 0) return { rows: [], errors: table.errors }

  const { index } = table
  const errors: CsvParseError[] = []
  const rows: ReviewScoreCsvRow[] = []
  for (const { line, cells } of table.lines) {
    const capturedDate = normalizeDate(cells[index.capturedDate] ?? "")
    const source = (cells[index.source] ?? "").trim()
    const score = parseNumber(cells[index.score] ?? "")
    // 行が列より短く終わった場合は「列が無い」として既存の件数を残す。末尾のカンマまで書いた空欄だけを null（消す）にする
    const reviewCountPresent = index.reviewCount >= 0 && index.reviewCount < cells.length
    const reviewCount = reviewCountPresent ? parseNumber(cells[index.reviewCount] ?? "") : null

    const problems: string[] = []
    // 引用符の無い "1,234" は CSV では2つのセルになる。1件として保存しないよう、見出しより右の余分な値を止める
    if (cells.slice(table.width).some((cell) => cell.trim() !== "")) {
      problems.push('余分なセルがあります。桁区切りの数値は "1,234" のように引用符で囲んでください')
    }
    if (!capturedDate) problems.push("取得日は YYYY-MM-DD または YYYY/M/D 形式で入力してください")
    if (!source) problems.push("取得元を入力してください")
    if (score === null || Number.isNaN(score)) problems.push("評価点を数値で入力してください")
    if (reviewCount !== null && (Number.isNaN(reviewCount) || !Number.isInteger(reviewCount) || reviewCount < 0)) {
      problems.push("口コミ件数は0以上の整数で入力してください")
    }
    if (problems.length > 0) {
      errors.push({ line, message: problems.join("／") })
      continue
    }
    rows.push({ capturedDate: capturedDate!, source, score: score!, ...(reviewCountPresent ? { reviewCount } : {}) })
  }
  return { rows, errors }
}
