import { describe, expect, it } from "vitest"

import { parseReviewScoresCsv, REVIEW_SCORES_CSV_TEMPLATE } from "@/lib/review-scores-csv"

describe("parseReviewScoresCsv（R-4-4）", () => {
  it("テンプレートをそのまま読める", () => {
    expect(parseReviewScoresCsv(REVIEW_SCORES_CSV_TEMPLATE)).toEqual({
      rows: [
        { capturedDate: "2026-09-01", source: "rakuten", score: 4.2, reviewCount: 120 },
        { capturedDate: "2026-09-01", source: "google", score: 4.05, reviewCount: 80 },
      ],
      errors: [],
    })
  })

  it("Excel 保存の BOM・CRLF・列の並び替え・英語見出し・空の口コミ件数を受け付ける", () => {
    const text = "﻿source,capturedDate,score,reviewCount\r\nRakuten,2026/9/20,4.2,\r\n\r\n"
    expect(parseReviewScoresCsv(text)).toEqual({
      rows: [{ capturedDate: "2026-09-20", source: "Rakuten", score: 4.2, reviewCount: null }],
      errors: [],
    })
  })

  it("口コミ件数の列が無ければ送らない", () => {
    const { rows, errors } = parseReviewScoresCsv("取得日,取得元,評価点\n2026-09-01,rakuten,4.2\n")
    expect(errors).toEqual([])
    expect(rows).toEqual([{ capturedDate: "2026-09-01", source: "rakuten", score: 4.2 }])
    expect("reviewCount" in rows[0]).toBe(false)
  })

  it("行が短く終わった口コミ件数は送らず、末尾の空欄だけを消す", () => {
    const { rows, errors } = parseReviewScoresCsv("取得日,取得元,評価点,口コミ件数\n2026-09-01,rakuten,4.2\n2026-09-01,google,4.1,\n")
    expect(errors).toEqual([])
    expect(rows).toEqual([
      { capturedDate: "2026-09-01", source: "rakuten", score: 4.2 },
      { capturedDate: "2026-09-01", source: "google", score: 4.1, reviewCount: null },
    ])
  })

  it("引用符の無い桁区切りは1件として保存せず、引用符で囲んだ桁区切りは読める", () => {
    const bad = parseReviewScoresCsv("取得日,取得元,評価点,口コミ件数\n2026-09-01,rakuten,4.2,1,234\n")
    expect(bad.rows).toEqual([])
    expect(bad.errors[0].message).toContain("引用符で囲んでください")
    const good = parseReviewScoresCsv('取得日,取得元,評価点,口コミ件数\n2026-09-01,rakuten,4.2,"1,234"\n')
    expect(good.errors).toEqual([])
    expect(good.rows[0].reviewCount).toBe(1234)
  })

  it("形式の誤りはファイル上の行番号つきで返す", () => {
    const text = "取得日,取得元,評価点,口コミ件数\n2026-09-01,rakuten,4.2,120\n9月2日,,abc,-1\n"
    const { rows, errors } = parseReviewScoresCsv(text)
    expect(rows).toHaveLength(1)
    expect(errors).toEqual([
      {
        line: 3,
        message: "取得日は YYYY-MM-DD または YYYY/M/D 形式で入力してください／取得元を入力してください／評価点を数値で入力してください／口コミ件数は0以上の整数で入力してください",
      },
    ])
  })

  it("必要な列が無ければ見出し行のエラーにする", () => {
    const { errors } = parseReviewScoresCsv("取得日,取得元\n2026-09-01,rakuten\n")
    expect(errors[0]).toMatchObject({ line: 1 })
    expect(errors[0].message).toContain("評価点")
  })
})
