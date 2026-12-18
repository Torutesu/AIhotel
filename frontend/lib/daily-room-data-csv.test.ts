import { describe, it, expect } from "vitest"

import { parseDailyRoomDataCsv } from "@/lib/daily-room-data-csv"

describe("parseDailyRoomDataCsv（R-4-4）", () => {
  it("日本語・英語の見出しを読み、任意列が無ければ項目を付けない", () => {
    const jp = parseDailyRoomDataCsv('日付,部屋タイプコード,料金ランク,販売室数,室料売上\n2026/9/1,STD,12,30,"600,000"\n')
    expect(jp.errors).toEqual([])
    expect(jp.rows).toEqual([{ date: "2026-09-01", roomTypeCode: "STD", priceRank: 12, soldRooms: 30, revenue: 600000 }])
    expect(jp.rows[0]).not.toHaveProperty("price1P")

    const en = parseDailyRoomDataCsv("date,roomTypeCode,price2P,soldRooms\n2026-09-01,TWIN,36000,20\n")
    expect(en.errors).toEqual([])
    expect(en.rows).toEqual([{ date: "2026-09-01", roomTypeCode: "TWIN", price2P: 36000, soldRooms: 20 }])
  })

  it("任意列があって空欄なら null として送る", () => {
    const parsed = parseDailyRoomDataCsv("日付,部屋タイプコード,料金ランク,販売室数\n2026-09-01,STD,,30\n")
    expect(parsed.errors).toEqual([])
    expect(parsed.rows[0]).toMatchObject({ priceRank: null, soldRooms: 30 })
  })

  it("行が短く終わった任意列は既存値を残し、末尾カンマの空欄だけ消す", () => {
    const truncated = parseDailyRoomDataCsv("日付,部屋タイプコード,販売室数,料金ランク\n2026-09-01,STD,30\n")
    expect(truncated.errors).toEqual([])
    expect(truncated.rows).toEqual([{ date: "2026-09-01", roomTypeCode: "STD", soldRooms: 30 }])

    const explicitBlank = parseDailyRoomDataCsv("日付,部屋タイプコード,販売室数,料金ランク\n2026-09-01,STD,30,\n")
    expect(explicitBlank.errors).toEqual([])
    expect(explicitBlank.rows).toEqual([{ date: "2026-09-01", roomTypeCode: "STD", soldRooms: 30, priceRank: null }])
  })

  it("料金だけを消す修正は空欄のまま送れる", () => {
    const parsed = parseDailyRoomDataCsv("日付,部屋タイプコード,料金ランク\n2026-09-01,STD,\n")
    expect(parsed.errors).toEqual([])
    expect(parsed.rows).toEqual([{ date: "2026-09-01", roomTypeCode: "STD", priceRank: null }])
  })

  it("実績項目の列が無い行と形式の誤りを行番号で返す", () => {
    const noMetrics = parseDailyRoomDataCsv("日付,部屋タイプコード\n2026-09-01,STD\n")
    expect(noMetrics.rows).toEqual([])
    expect(noMetrics.errors).toEqual([
      { line: 2, message: "料金ランク・人数別料金・販売室数・室料売上のどれか1つは入力してください" },
    ])

    const invalidDate = parseDailyRoomDataCsv("日付,部屋タイプコード,料金ランク\n9月1日,STD,12\n")
    expect(invalidDate.rows).toEqual([])
    expect(invalidDate.errors).toEqual([
      { line: 2, message: "日付は YYYY-MM-DD または YYYY/M/D 形式で入力してください" },
    ])
  })

  it("負の数・小数の室数・0以下のランクは形式エラーにする", () => {
    const parsed = parseDailyRoomDataCsv("日付,部屋タイプコード,料金ランク,販売室数\n2026-09-01,STD,0,1.5\n")
    expect(parsed.rows).toEqual([])
    expect(parsed.errors[0].message).toContain("販売室数は整数で入力してください")
    expect(parsed.errors[0].message).toContain("料金ランクは1以上で入力してください")
  })
})
