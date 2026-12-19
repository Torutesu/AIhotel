import { describe, it, expect } from 'vitest'
import { aggregatePerformance, type PerformanceLastYear } from './monthPerformance.js'

// 曜日別・日のタイプ別パフォーマンス（2026-10 PDF c分析01実績推移2）: 当月以降は実績＋予約、前年同曜日と比べる

const d = (y: number, m: number, day: number) => new Date(Date.UTC(y, m - 1, day))

describe('aggregatePerformance', () => {
  const lastYear = new Map<number, PerformanceLastYear>([
    [d(2025, 10, 3).getTime(), { date: d(2025, 10, 3), soldRooms: 80, revenue: 1_600_000 }],
    [d(2025, 10, 10).getTime(), { date: d(2025, 10, 10), soldRooms: 60, revenue: 1_200_000 }],
  ])

  it('販売室数は実績＋予約、ADR・REV-Per・売上は実績の日だけで出す', () => {
    const row = aggregatePerformance(
      [
        { date: d(2026, 10, 2), soldRooms: 90, revenue: 2_250_000, onHandRooms: null }, // 結果
        { date: d(2026, 10, 9), soldRooms: null, revenue: null, onHandRooms: 50 }, // 予約
        { date: d(2026, 10, 16), soldRooms: null, revenue: null, onHandRooms: null }, // 記録なし（数えない）
      ],
      lastYear,
      100
    )
    expect(row).toMatchObject({ days: 2, actualDays: 1, soldRooms: 140, onHandRooms: 50, revenue: 2_250_000, occupancy: 0.7, adr: 25_000, revPar: 22_500 })
    expect(row.dates).toEqual(['2026-10-02', '2026-10-09'])
    // 前年同曜日（364日前）の 10/3・10/10
    expect(row.lastYear).toEqual({ days: 2, soldRooms: 140, revenue: 2_800_000, occupancy: 0.7, adr: 20_000 })
  })

  it('販売可能室数で割り、先の日は予約明細の室料を売上・ADR に足す', () => {
    const row = aggregatePerformance(
      [
        { date: d(2026, 10, 2), soldRooms: 90, revenue: 2_250_000, onHandRooms: null, availableRooms: 90 },
        // 予約 50室のうち室料の分かる 40室で 800,000
        { date: d(2026, 10, 9), soldRooms: null, revenue: null, onHandRooms: 50, availableRooms: 100, onHandRevenue: { revenue: 800_000, rooms: 40 } },
      ],
      new Map(),
      100
    )
    expect(row).toMatchObject({ soldRooms: 140, revenue: 3_050_000, occupancy: Math.round((140 / 190) * 1000) / 1000, adr: Math.round(3_050_000 / 130), revPar: Math.round(3_050_000 / 190) })
  })

  it('実績の室料が無い日は ADR・REV-Per の分母から外す', () => {
    const row = aggregatePerformance(
      [
        // 販売室数だけ分かり、室料は未取り込みの日。稼働率には入るが、室料の単価・1室あたり売上の分母には入らない
        { date: d(2026, 10, 2), soldRooms: 90, revenue: null, onHandRooms: null, availableRooms: 90 },
        { date: d(2026, 10, 9), soldRooms: 50, revenue: 1_000_000, onHandRooms: null, availableRooms: 100 },
      ],
      new Map(),
      100
    )
    expect(row).toMatchObject({
      soldRooms: 140,
      revenue: 1_000_000,
      occupancy: Math.round((140 / 190) * 1000) / 1000,
      adr: 20_000,
      revPar: 10_000,
    })
  })

  it('予約0室の先の日は売上0としてREV-Perの分母に入れる', () => {
    const row = aggregatePerformance(
      [
        { date: d(2026, 10, 2), soldRooms: 90, revenue: 2_250_000, onHandRooms: null, availableRooms: 100 },
        { date: d(2026, 10, 9), soldRooms: null, revenue: null, onHandRooms: 0, availableRooms: 100, onHandRevenue: { revenue: 0, rooms: 0 } },
      ],
      new Map(),
      100
    )
    expect(row).toMatchObject({ soldRooms: 90, revenue: 2_250_000, occupancy: 0.45, adr: 25_000, revPar: 11_250 })
  })

  it('前年の室料が無い日も前年ADRの分母から外す', () => {
    const row = aggregatePerformance(
      [
        { date: d(2026, 10, 2), soldRooms: 80, revenue: 1_600_000, onHandRooms: null },
        { date: d(2026, 10, 9), soldRooms: 60, revenue: 1_200_000, onHandRooms: null },
      ],
      new Map<number, PerformanceLastYear>([
        [d(2025, 10, 3).getTime(), { date: d(2025, 10, 3), soldRooms: 80, revenue: null }],
        [d(2025, 10, 10).getTime(), { date: d(2025, 10, 10), soldRooms: 50, revenue: 1_000_000 }],
      ]),
      100
    )
    expect(row.lastYear).toMatchObject({ soldRooms: 130, revenue: 1_000_000, adr: 20_000 })
  })

  it('販売室数が不明で室料だけ分かる実績日も売上に入れ、ADRの分子には入れない', () => {
    const row = aggregatePerformance(
      [
        { date: d(2026, 10, 2), soldRooms: 30, revenue: 600_000, onHandRooms: null, availableRooms: 100 },
        // 販売室数は未取り込みだが室料30万円は分かる日。売上・REV-Per には入れるが、室数の分からない室料をADRの分子に入れると単価が高く出る
        { date: d(2026, 10, 9), soldRooms: null, revenue: 300_000, onHandRooms: null, availableRooms: 100 },
      ],
      new Map(),
      100
    )
    expect(row).toMatchObject({
      days: 2,
      actualDays: 2,
      soldRooms: 30,
      revenue: 900_000,
      occupancy: 0.3,
      adr: 20_000,
      revPar: 4_500,
    })
  })

  it('室料の分かる実績日には予約を二重に足さない', () => {
    const row = aggregatePerformance(
      [
        // 実績の室料が既に入っている日に、その日の予約室数・予約室料まで足すと二重計上になる
        { date: d(2026, 10, 2), soldRooms: null, revenue: 300_000, onHandRooms: 20, availableRooms: 100, onHandRevenue: { revenue: 200_000, rooms: 10 } },
      ],
      new Map(),
      100
    )
    expect(row).toMatchObject({ days: 1, actualDays: 1, soldRooms: 0, onHandRooms: 0, revenue: 300_000, revPar: 3_000 })
  })

  it('記録が1日も無ければ稼働・ADR は null', () => {
    expect(aggregatePerformance([], new Map(), 100)).toMatchObject({ days: 0, occupancy: null, adr: null, revPar: null, lastYear: null })
  })
})
