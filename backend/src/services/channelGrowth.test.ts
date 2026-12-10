import { describe, it, expect } from 'vitest'
import { rankChannelGrowth, type GrowthReservation } from './channelGrowth.js'

const TODAY = new Date(Date.UTC(2026, 11, 10))
const d = (day: number) => new Date(Date.UTC(2026, 11, day))
const r = (day: number, channel: string | null, rooms = 1, nights = 1, revenue: number | null = 10000): GrowthReservation => ({ bookedDate: d(day), rooms, nights, revenue, channel })

describe('rankChannelGrowth（伸び率の高いサイト）', () => {
  it('直近7日とその前の7日の室泊数を比べ、伸び率の高い順に3件', () => {
    const rows = [
      // 楽天: 前 4 → 直近 8（+100%）
      r(1, 'RAKUTEN', 2, 2), r(4, 'RAKUTEN', 4, 2),
      // じゃらん: 前 10 → 直近 12（+20%）
      r(3, 'JALAN', 10), r(9, 'JALAN', 12),
      // 公式: 前 5 → 直近 3（-40%）
      r(2, 'WEB', 5), r(10, 'WEB', 3),
      // Booking: 前 0 → 直近 6（新規）
      r(8, 'BOOKING', 6),
      // 一休: 直近 2 は少なすぎて順位に入れない
      r(9, 'IKYU', 2),
      // 期間外（14日より前・未来）は数えない
      { ...r(1, 'RAKUTEN', 50), bookedDate: new Date(Date.UTC(2026, 10, 26)) }, r(11, 'RAKUTEN', 50),
    ]
    const result = rankChannelGrowth(rows, TODAY, 7, new Map([['RAKUTEN', '楽天トラベル']]))
    expect(result.current).toEqual({ from: '2026-12-04', to: '2026-12-10' })
    expect(result.previous).toEqual({ from: '2026-11-27', to: '2026-12-03' })
    expect(result.top.map((c) => [c.name, c.growthRate])).toEqual([
      ['楽天トラベル', 1],
      ['JALAN', 0.2],
      ['WEB', -0.4],
    ])
    expect(result.channels.find((c) => c.channel === 'BOOKING')).toMatchObject({ roomNights: 6, previousRoomNights: 0, growthRate: null })
    expect(result.totals).toEqual({ roomNights: 8 + 12 + 3 + 6 + 2, previousRoomNights: 4 + 10 + 5 })
  })

  it('伸び率の出ない新規のチャネルは、伸び率のあるチャネルの後ろに並べる。チャネルが空なら「不明」', () => {
    const rows = [r(9, 'A', 5), r(2, 'A', 5), r(9, null, 9), r(9, ' ', 1)]
    const result = rankChannelGrowth(rows, TODAY, 7)
    expect(result.top.map((c) => c.name)).toEqual(['A', '不明'])
    expect(result.channels.find((c) => c.name === '不明')?.roomNights).toBe(10)
  })

  it('売上は直近の期間だけを合計し、無い値は 0 とみなす', () => {
    const result = rankChannelGrowth([r(9, 'A', 1, 1, 12345.6), r(9, 'A', 1, 1, null), r(1, 'A', 1, 1, 99999)], TODAY, 7)
    expect(result.channels[0].revenue).toBe(12346)
  })
})
