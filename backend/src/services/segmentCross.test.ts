import { describe, expect, it } from 'vitest'
import { aggregateCross, typeGroupOf, type CrossReservation } from './segmentCross.js'

const d = (s: string) => new Date(`${s}T00:00:00Z`)
const r = (over: Partial<CrossReservation>): CrossReservation => ({
  checkInDate: d('2026-12-01'),
  nights: 1,
  rooms: 1,
  guests: 2,
  revenue: 20000,
  cancelledDate: null,
  channel: '楽天',
  region: '東京都',
  market: null,
  source: null,
  segment: 'INDIVIDUAL',
  groupType: null,
  roomTypeId: 'TWN',
  ...over,
})
const roomTypes = [
  { id: 'TWN', name: 'ツイン', capacity: 2 },
  { id: 'SGL', name: 'シングル', capacity: 1 },
]
const base = { from: d('2026-12-01'), to: d('2026-12-02'), scope: 'total' as const, cancelled: false, includeRoomType: false, roomTypes }

describe('aggregateCross', () => {
  const rows = [
    r({ nights: 3, revenue: 60000, rooms: 2 }), // 期間内は 12/1・12/2 の2泊
    r({ channel: '公式', region: null, roomTypeId: 'SGL', guests: 1, revenue: null }),
    r({ segment: 'GROUP', groupType: '修学旅行', channel: '公式', rooms: 10, guests: 30, revenue: 100000 }),
    r({ cancelledDate: d('2026-11-20'), channel: '楽天' }),
  ]

  it('期間の泊でチャネル別に室泊・人泊・ADR・予約件数・構成比を出す（取消は除く）', () => {
    const { rows: out, totalRoomNights } = aggregateCross(rows, { ...base, key: 'channel' })
    expect(totalRoomNights).toBe(15)
    expect(out[0]).toEqual({ key: '公式', roomType: null, roomNights: 11, guestNights: 31, revenue: 100000, adr: 10000, reservations: 2, share: 73.3 })
    expect(out[1]).toMatchObject({ key: '楽天', roomNights: 4, guestNights: 4, revenue: 40000, adr: 10000, reservations: 1 })
  })

  it('個人だけ・団体だけ、地域の未設定、部屋タイプの掛け合わせ、タイプグループ、キャンセル分析', () => {
    expect(aggregateCross(rows, { ...base, key: 'channel', scope: 'individual' }).rows.find((x) => x.key === '公式')?.roomNights).toBe(1)
    expect(aggregateCross(rows, { ...base, key: 'segment', scope: 'group' }).rows.map((x) => x.key)).toEqual(['団体（修学旅行）'])
    expect(aggregateCross(rows, { ...base, key: 'region' }).rows.map((x) => x.key)).toEqual(['東京都', '（未設定）'])
    const crossed = aggregateCross(rows, { ...base, key: 'channel', includeRoomType: true }).rows
    expect(crossed.map((x) => `${x.key}/${x.roomType}`)).toEqual(['公式/ツイン', '楽天/ツイン', '公式/シングル'])
    expect(aggregateCross(rows, { ...base, key: 'typeGroup' }).rows.map((x) => x.key)).toEqual(['ダブル・ツイン', 'シングル'])
    const cancelled = aggregateCross(rows, { ...base, key: 'channel', cancelled: true })
    expect(cancelled.rows).toEqual([expect.objectContaining({ key: '楽天', roomNights: 1 })])
    expect(cancelled.daily).toEqual([
      { date: '2026-12-01', values: { 楽天: 1 } },
      { date: '2026-12-02', values: {} },
    ])
  })

  it('タイプグループは定員から', () => {
    expect([1, 2, 3, 4, undefined].map(typeGroupOf)).toEqual(['シングル', 'ダブル・ツイン', 'トリプル', '4名以上', '（未設定）'])
  })
})
