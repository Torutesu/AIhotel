import { describe, it, expect } from 'vitest'
import { aggregateChannels, aggregateChannelsDetailed, aggregateRoomTypes, onHandMetrics } from './analysisService.js'

const d = (y: number, m: number, day: number) => new Date(Date.UTC(y, m - 1, day))

describe('aggregateChannels（#88。2026-10: 前年同月比・構成比・稼働率）', () => {
  it('チャネルごとに合計し、売上・室数の構成比、ADR、稼働率、前年同月比を出して売上順に並べる', () => {
    const rows = aggregateChannels(
      [
        { channel: '楽天', roomsSold: 10, revenue: 150_000 },
        { channel: '公式', roomsSold: 20, revenue: 400_000 },
        { channel: '楽天', roomsSold: 10, revenue: 150_000 },
      ],
      [
        { channel: '公式', roomsSold: 18, revenue: 320_000 },
        { channel: 'じゃらん', roomsSold: 3, revenue: 50_000 },
      ],
      100
    )
    expect(rows).toEqual([
      {
        channel: '公式',
        roomsSold: 20,
        revenue: 400_000,
        revenueRoomsSold: 20,
        revenueForAdr: 400_000,
        adr: 20_000,
        occupancy: 0.2,
        revenueShare: 57.1,
        roomsShare: 50,
        lastYearRoomsSold: 18,
        lastYearRevenue: 320_000,
        revenueYoy: 25,
        name: null,
        category: null,
        commissionRate: null,
        netRevenue: null,
        netAdr: null,
      },
      {
        channel: '楽天',
        roomsSold: 20,
        revenue: 300_000,
        revenueRoomsSold: 20,
        revenueForAdr: 300_000,
        adr: 15_000,
        occupancy: 0.2,
        revenueShare: 42.9,
        roomsShare: 50,
        lastYearRoomsSold: null,
        lastYearRevenue: null,
        revenueYoy: null,
        name: null,
        category: null,
        commissionRate: null,
        netRevenue: null,
        netAdr: null,
      },
    ])
  })

  it('室料の無い日はADRの分母から外す', () => {
    const rows = aggregateChannels(
      [
        { channel: '楽天', roomsSold: 10, revenue: 150_000 },
        { channel: '楽天', roomsSold: 10, revenue: null },
      ],
      [],
      100
    )
    expect(rows[0]).toMatchObject({ roomsSold: 20, revenue: 150_000, adr: 15_000 })
    const fromReservations = aggregateChannels([{ channel: '楽天', roomsSold: 20, revenue: 150_000, revenueRoomsSold: 10 }], [], 100)
    expect(fromReservations[0]).toMatchObject({ adr: 15_000 })
  })

  it('室数の分からない室料は売上に入れるがADRの分子分母に入れない', () => {
    const rows = aggregateChannels(
      [
        { channel: '楽天', roomsSold: 10, revenue: 150_000 },
        { channel: '楽天', roomsSold: null, revenue: 30_000 },
      ],
      [],
      100
    )
    expect(rows[0]).toMatchObject({ roomsSold: 10, revenue: 180_000, revenueRoomsSold: 10, revenueForAdr: 150_000, adr: 15_000 })
  })
})

describe('aggregateRoomTypes（#88）', () => {
  it('部屋タイプの室数と実績日数から稼働率を出し、実績の無いタイプも0で返す。前年同月の実績があれば比べる', () => {
    const rows = aggregateRoomTypes(
      [
        { id: 't1', name: 'ツイン', code: 'TWN', count: 10 },
        { id: 't2', name: 'スイート', code: 'STE', count: 2 },
      ],
      [
        { roomTypeId: 't1', soldRooms: 8, revenue: 160_000 },
        { roomTypeId: 't1', soldRooms: 6, revenue: 120_000 },
      ],
      2,
      [{ roomTypeId: 't1', soldRooms: 12, revenue: 200_000 }]
    )
    expect(rows[0]).toMatchObject({ soldRooms: 14, revenue: 280_000, adr: 20_000, occupancy: 0.7, revenueShare: 100, roomsShare: 100, revenueYoy: 40 })
    expect(rows[1]).toMatchObject({ soldRooms: 0, revenue: 0, adr: null, occupancy: 0, revenueShare: 0, lastYearRevenue: null, revenueYoy: null })
  })

  it('室料の無い実績と予約はADRの分母から外す', () => {
    const rows = aggregateRoomTypes(
      [{ id: 't1', name: 'ツイン', code: 'TWN', count: 10 }],
      [
        { roomTypeId: 't1', soldRooms: 10, revenue: 150_000 },
        { roomTypeId: 't1', soldRooms: 10, revenue: null },
      ],
      2
    )
    expect(rows[0]).toMatchObject({ soldRooms: 20, revenue: 150_000, revenueRoomsSold: 10, adr: 15_000 })
    const fromReservations = aggregateRoomTypes(
      [{ id: 't1', name: 'ツイン', code: 'TWN', count: 10 }],
      [{ roomTypeId: 't1', soldRooms: 20, revenue: 150_000, revenueRoomsSold: 10 }],
      2
    )
    expect(fromReservations[0]).toMatchObject({ adr: 15_000 })
  })

  it('実績行があるのに販売室数が無いときは、0室ではなく不明にする', () => {
    const rows = aggregateRoomTypes(
      [{ id: 't1', name: 'ツイン', code: 'TWN', count: 10 }],
      [{ roomTypeId: 't1', soldRooms: null, revenue: 160_000 }],
      1
    )
    expect(rows[0]).toMatchObject({ soldRooms: null, revenue: 160_000, adr: null, occupancy: null, revenueShare: 100, roomsShare: null })
  })

  it('一覧に無い（無効にした）部屋タイプの実績は構成比の分母に入れない', () => {
    const rows = aggregateRoomTypes(
      [{ id: 't1', name: 'ツイン', code: 'TWN', count: 10 }],
      [
        { roomTypeId: 't1', soldRooms: 8, revenue: 160_000 },
        { roomTypeId: 'gone', soldRooms: 8, revenue: 160_000 },
      ],
      1
    )
    expect(rows[0]).toMatchObject({ revenueShare: 100, roomsShare: 100 })
  })

  it('室料の無い日はADRの分母から外す', () => {
    const rows = aggregateRoomTypes(
      [{ id: 't1', name: 'ツイン', code: 'TWN', count: 10 }],
      [
        { roomTypeId: 't1', soldRooms: 8, revenue: 160_000 },
        { roomTypeId: 't1', soldRooms: 6, revenue: null },
      ],
      2
    )
    expect(rows[0]).toMatchObject({ soldRooms: 14, revenue: 160_000, adr: 20_000 })
  })
})

describe('onHandMetrics（予約実数 — 2026-10）', () => {
  it('結果の出ていない日は今の予約室数を返し、過去の日・記録の無い日は null', () => {
    const today = d(2026, 10, 20)
    const stay = d(2026, 10, 25)
    const points = [{ stayDate: stay, daysBefore: 5, roomsBooked: 42 }]
    expect(onHandMetrics(stay, today, points, 100)).toEqual({ soldRooms: 42, occupancy: 0.42, adr: null, revPar: null, revenue: null, revenueRooms: null })
    expect(onHandMetrics(d(2026, 10, 19), today, points, 100)).toBeNull()
    expect(onHandMetrics(stay, today, [], 100)).toBeNull()
    // 販売可能室数で割り、予約明細があれば単価・売上・REV-Per も出す
    expect(onHandMetrics(stay, today, points, 84, { roomsWithRevenue: 40, revenue: 800000, adr: 20000 })).toEqual({
      soldRooms: 42,
      occupancy: 0.5,
      adr: 20000,
      revPar: 9524,
      revenue: 800000,
      revenueRooms: 40,
    })
    expect(onHandMetrics(stay, today, [{ stayDate: stay, daysBefore: 5, roomsBooked: 0 }], 84)).toEqual({
      soldRooms: 0,
      occupancy: 0,
      adr: null,
      revPar: 0,
      revenue: 0,
      revenueRooms: 0,
    })
  })
})

describe('ネット ADR・区分（販売チャネルのマスタ — A-06）', () => {
  it('手数料率のあるチャネルは手数料を引いた売上と ADR、区分ごとにも集計する', async () => {
    const { aggregateChannelCategories } = await import('./analysisService.js')
    const { channelLookup } = await import('./salesChannelService.js')
    const lookup = channelLookup([
      { code: 'RAKUTEN', name: '楽天トラベル', category: 'OTA', commissionRate: 0.1 },
      { code: 'JTB', name: 'JTB', category: 'リアルAGT', commissionRate: 0.15 },
    ])
    const rows = aggregateChannels(
      [
        { channel: '楽天トラベル', roomsSold: 10, revenue: 200000 },
        { channel: 'jtb', roomsSold: 5, revenue: 100000 },
        { channel: '公式', roomsSold: 5, revenue: 120000 },
      ],
      [],
      100,
      lookup
    )
    const rakuten = rows.find((r) => r.channel === '楽天トラベル')!
    expect(rakuten).toMatchObject({ category: 'OTA', commissionRate: 0.1, netRevenue: 180000, netAdr: 18000 })
    expect(rows.find((r) => r.channel === '公式')).toMatchObject({ category: null, netRevenue: null, netAdr: null })
    const cats = aggregateChannelCategories(rows)
    expect(cats.find((c) => c.category === 'リアルAGT')).toMatchObject({ netRevenue: 85000, netAdr: 17000 })
    expect(cats.find((c) => c.category === '未分類')).toMatchObject({ netRevenue: 120000 })
  })

  it('表示名が別チャネルの code と同じでも、code の指定は code 側に当てる', async () => {
    const { channelLookup } = await import('./salesChannelService.js')
    const lookup = channelLookup([
      { code: 'RAKUTEN', name: '楽天トラベル', category: 'OTA', commissionRate: 0.1 },
      { code: 'DIRECT_PLUS', name: 'RAKUTEN', category: '直販', commissionRate: 0 },
    ])
    expect(lookup('rakuten')?.code).toBe('RAKUTEN')
    expect(lookup('direct_plus')?.code).toBe('DIRECT_PLUS')
  })

  it('大文字小文字だけの違いで重なった code でも完全一致は当て、曖昧な表記だけ外す', async () => {
    const { channelLookup } = await import('./salesChannelService.js')
    const lookup = channelLookup([
      { code: 'RAKUTEN', name: '楽天トラベル', category: 'OTA', commissionRate: 0.1 },
      { code: 'rakuten', name: '楽天（旧）', category: 'OTA', commissionRate: 0.1 },
      { code: 'JTB', name: '代理店', category: 'リアルAGT', commissionRate: 0.15 },
      { code: 'AGT', name: '代理店', category: 'リアルAGT', commissionRate: 0.12 },
    ])
    expect(lookup('RAKUTEN')?.code).toBe('RAKUTEN')
    expect(lookup('rakuten')?.code).toBe('rakuten')
    expect(lookup('Rakuten')).toBeUndefined()
    expect(lookup('楽天（旧）')?.code).toBe('rakuten')
    expect(lookup('代理店')).toBeUndefined()
    expect(lookup('JTB')?.code).toBe('JTB')
    expect(lookup('AGT')?.code).toBe('AGT')
  })

  it('売上の定義が税込みなら、税を外してから手数料を引く（A-05）', async () => {
    const { aggregateChannelCategories } = await import('./analysisService.js')
    const { channelLookup } = await import('./salesChannelService.js')
    const lookup = channelLookup([{ code: 'RAKUTEN', name: '楽天トラベル', category: 'OTA', commissionRate: 0.1 }])
    const rows = aggregateChannels(
      [
        { channel: '楽天トラベル', roomsSold: 10, revenue: 220000 },
        { channel: '公式', roomsSold: 5, revenue: 110000 },
      ],
      [],
      100,
      lookup,
      true
    )
    // 220,000 ÷ 1.1 × 0.9 = 180,000
    expect(rows.find((r) => r.channel === '楽天トラベル')).toMatchObject({ netRevenue: 180000, netAdr: 18000 })
    expect(aggregateChannelCategories(rows, true).find((c) => c.category === '未分類')).toMatchObject({ netRevenue: 100000 })
  })

  it('室料の無い日はネットADRと区分ADRの分母からも外す', async () => {
    const { aggregateChannelCategories } = await import('./analysisService.js')
    const { channelLookup } = await import('./salesChannelService.js')
    const lookup = channelLookup([{ code: 'RAKUTEN', name: '楽天トラベル', category: 'OTA', commissionRate: 0.1 }])
    const detailed = aggregateChannelsDetailed(
      [
        { channel: '楽天トラベル', roomsSold: 10, revenue: 200000 },
        { channel: '楽天トラベル', roomsSold: 10, revenue: null },
      ],
      [],
      100,
      lookup
    )
    expect(detailed.rows[0]).toMatchObject({ adr: 20000, netAdr: 18000 })
    expect(aggregateChannelCategories(detailed.rows, false, detailed.revenueBasis)[0]).toMatchObject({ adr: 20000, netAdr: 18000 })
    expect(aggregateChannelCategories(detailed.rows, false)[0]).toMatchObject({ adr: 20000, netAdr: 18000 })
  })
})
