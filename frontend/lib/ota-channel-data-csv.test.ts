import { describe, it, expect } from "vitest"

import { OTA_CHANNEL_DATA_CSV_TEMPLATE, parseOtaChannelDataCsv } from "@/lib/ota-channel-data-csv"

describe("parseOtaChannelDataCsv（R-4-4）", () => {
  it("テンプレートをそのまま読める", () => {
    const { rows, errors } = parseOtaChannelDataCsv(OTA_CHANNEL_DATA_CSV_TEMPLATE)
    expect(errors).toEqual([])
    expect(rows).toEqual([
      { date: "2026-09-01", channel: "RAKUTEN", roomsSold: 30, revenue: 600000, campaignFlag: true },
      { date: "2026-09-01", channel: "JALAN", roomsSold: 20, revenue: 380000, campaignFlag: false },
    ])
  })

  it("列の順番と英語見出し、スラッシュ区切りの日付を受け付ける", () => {
    const parsed = parseOtaChannelDataCsv('revenue,channel,date,roomsSold\n"600,000",楽天トラベル,2026/9/1,30\n')
    expect(parsed.errors).toEqual([])
    expect(parsed.rows).toEqual([{ date: "2026-09-01", channel: "楽天トラベル", roomsSold: 30, revenue: 600000 }])
  })

  it("行が短く終わった任意列は既存値を残し、末尾カンマの空欄だけ消す", () => {
    const truncated = parseOtaChannelDataCsv("日付,チャネル,販売室数,室料売上\n2026-09-01,RAKUTEN,30\n")
    expect(truncated.errors).toEqual([])
    expect(truncated.rows).toEqual([{ date: "2026-09-01", channel: "RAKUTEN", roomsSold: 30 }])

    const explicitBlank = parseOtaChannelDataCsv("日付,チャネル,販売室数,室料売上\n2026-09-01,RAKUTEN,30,\n")
    expect(explicitBlank.errors).toEqual([])
    expect(explicitBlank.rows).toEqual([{ date: "2026-09-01", channel: "RAKUTEN", roomsSold: 30, revenue: null }])
  })

  it("販促の空欄は送らず、0 なら消す修正になる", () => {
    const parsed = parseOtaChannelDataCsv("日付,チャネル,販売室数,販促\n2026-09-01,RAKUTEN,30,\n2026-09-02,RAKUTEN,30,0\n")
    expect(parsed.errors).toEqual([])
    expect(parsed.rows[0]).toEqual({ date: "2026-09-01", channel: "RAKUTEN", roomsSold: 30 })
    expect(parsed.rows[1]).toEqual({ date: "2026-09-02", channel: "RAKUTEN", roomsSold: 30, campaignFlag: false })
  })

  it("形式の誤りと実績項目の無い行を行番号つきで返す", () => {
    const parsed = parseOtaChannelDataCsv("日付,チャネル,販売室数\n9月1日,,abc\n2026-09-01,RAKUTEN\n")
    expect(parsed.rows).toEqual([])
    expect(parsed.errors).toHaveLength(2)
    expect(parsed.errors[0].line).toBe(2)
    expect(parsed.errors[0].message).toContain("日付は")
    expect(parsed.errors[0].message).toContain("チャネルを入力")
    expect(parsed.errors[0].message).toContain("販売室数は")
    expect(parsed.errors[1].message).toContain("どれか1つは入力")
  })
})
