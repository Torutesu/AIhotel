import { describe, expect, it } from 'vitest'
import { aggregateFree, allocateRoomTypeCapacity, type FreeRecord } from './freeAnalysis.js'

// フリー分析（D-13）: 予約明細の対象月の泊を1〜2つの軸で分ける
const d = (s: string) => new Date(`${s}T00:00:00Z`)
const r = (over: Partial<FreeRecord>): FreeRecord => ({
  bookedDate: d('2026-11-01'),
  checkInDate: d('2026-12-07'), // 月曜
  nights: 1,
  rooms: 1,
  guests: 2,
  revenue: 20000,
  cancelledDate: null,
  channel: '楽天トラベル',
  roomTypeCode: 'STD',
  segment: 'INDIVIDUAL',
  ...over,
})
const start = d('2026-12-01')
const end = d('2027-01-01')
const rows = [
  r({}),
  r({ checkInDate: d('2026-12-12'), rooms: 2, revenue: 60000, channel: 'じゃらん', bookedDate: d('2026-12-11') }), // 土曜・1日前
  r({ checkInDate: d('2026-12-14'), nights: 2, revenue: 40000 }), // 月・火
  r({ cancelledDate: d('2026-11-20'), rooms: 5 }), // 取消は数えない
  r({ checkInDate: d('2026-12-31'), nights: 2, channel: null, revenue: null }), // 12/31 だけが対象月。室料なし
]


describe('allocateRoomTypeCapacity', () => {
  const date = d('2026-12-07')
  const roomTypes = [
    { id: 'std', count: 10 },
    { id: 'lrg', count: 110 },
  ]
  const closure = { startDate: date, endDate: date, rooms: 5, roomTypeId: 'std' }

  it('停止込みで説明できる実績は、タイプ別の停止を除いた室数の比で配る', () => {
    const at = (roomTypeId: string) => allocateRoomTypeCapacity({ totalRooms: 120, roomTypes, roomTypeId, closures: [closure], date, actualAvailableRooms: 115 })
    expect(at('std')).toBe(5)
    expect(at('lrg')).toBe(110)
  })

  it('停止込みで説明できない実績は現在の室数比で配り、他のタイプを室数以上にしない', () => {
    const at = (roomTypeId: string) => allocateRoomTypeCapacity({ totalRooms: 120, roomTypes, roomTypeId, closures: [closure], date, actualAvailableRooms: 118 })
    expect(at('std')).toBeCloseTo(118 * (10 / 120))
    expect(at('lrg')).toBeCloseTo(118 * (110 / 120))
    expect(at('lrg')!).toBeLessThan(110)
  })

  it('客室数が後で減っても、過去の実績の分母を今の室数で切り詰めない', () => {
    const capacity = allocateRoomTypeCapacity({
      totalRooms: 80,
      roomTypes: [{ id: 'std', count: 80 }],
      roomTypeId: 'std',
      closures: [],
      date,
      actualAvailableRooms: 100,
    })
    expect(capacity).toBe(100)
  })

  it('ホテル全体の停止をタイプ別の停止と二重に数えない', () => {
    const hotelWideClosure = { startDate: date, endDate: date, rooms: 20, roomTypeId: null }
    const at = (roomTypeId: string) => allocateRoomTypeCapacity({ totalRooms: 120, roomTypes, roomTypeId, closures: [closure, hotelWideClosure], date })
    // 全体停止20室を、タイプ別停止5室を除いた115室の比で配る（配分の合計は 120 - 5 - 20 = 95）
    expect(at('std')).toBeCloseTo(5 - 20 * (5 / 115))
    expect(at('lrg')).toBeCloseTo(110 - 20 * (110 / 115))
    expect(at('std')! + at('lrg')!).toBeCloseTo(95)
  })
})

describe('aggregateFree', () => {
  it('単一軸: チャネル別の販売室数（多い順。チャネルの無い予約は「チャネル不明」）', () => {
    const res = aggregateFree(rows, { axis1: 'channel', metric: 'rooms' }, start, end, () => 10)
    expect(res.axis1Values).toEqual(['楽天トラベル', 'じゃらん', 'チャネル不明'])
    expect(res.rows).toEqual([
      { axis1: '楽天トラベル', axis2: null, value: 3 },
      { axis1: 'じゃらん', axis2: null, value: 2 },
      { axis1: 'チャネル不明', axis2: null, value: 1 },
    ])
    expect(res.reservations).toBe(4)
  })

  it('曜日の稼働率は「客室数 × その曜日の日数」で割り、ADR は室料のある泊だけ', () => {
    const occ = aggregateFree(rows, { axis1: 'dayofweek', metric: 'occupancy' }, start, end, () => 10)
    // 12月の月曜は 7・14・21・28 の4日 → 2室 ÷ 40
    expect(occ.rows.find((x) => x.axis1 === '月')?.value).toBe(5)
    const adr = aggregateFree(rows, { axis1: 'channel', metric: 'adr' }, start, end, () => 10)
    expect(adr.rows.find((x) => x.axis1 === '楽天トラベル')?.value).toBe(20000)
    expect(adr.rows.find((x) => x.axis1 === 'チャネル不明')?.value).toBeNull()
  })

  it('クロス: 予約期間 × 利用人数の予約数。空のセルは0', () => {
    const res = aggregateFree(rows, { axis1: 'booking', axis2: 'guests', metric: 'bookings' }, start, end, () => 10)
    // 区分は A-07（31-45・46-60日前）。12/7・12/14 は36・43日前、12/31 は60日前
    expect(res.axis1Values).toEqual(['1-3日前', '31-45日前', '46-60日前'])
    expect(res.axis2Values).toEqual(['1名', '2名'])
    expect(res.rows).toContainEqual({ axis1: '1-3日前', axis2: '1名', value: 1 }) // 2室2名
    expect(res.rows).toContainEqual({ axis1: '1-3日前', axis2: '2名', value: 0 })
    expect(res.rows).toContainEqual({ axis1: '31-45日前', axis2: '2名', value: 2 })
    expect(res.rows).toContainEqual({ axis1: '46-60日前', axis2: '2名', value: 1 })
  })

  it('部屋タイプと個人/団体でも分ける（部屋タイプは名前とコード、未連携はコード、無ければ不明）', () => {
    const typed = [
      r({ roomTypeCode: 'STD', rooms: 1 }),
      r({ roomTypeCode: 'MOD', roomType: { name: 'モデレートツイン', code: 'MOD' }, rooms: 3, segment: 'GROUP' }),
      r({ roomTypeCode: null, rooms: 2 }),
    ]
    const byRoomType = aggregateFree(typed, { axis1: 'roomType', metric: 'rooms' }, start, end, () => 10)
    expect(byRoomType.axis1Values).toEqual(['モデレートツイン（MOD）', '部屋タイプ不明', 'STD'])
    expect(byRoomType.rows).toEqual([
      { axis1: 'モデレートツイン（MOD）', axis2: null, value: 3 },
      { axis1: '部屋タイプ不明', axis2: null, value: 2 },
      { axis1: 'STD', axis2: null, value: 1 },
    ])

    const bySegment = aggregateFree(typed, { axis1: 'segment', metric: 'rooms' }, start, end, () => 10)
    expect(bySegment.rows).toEqual([
      { axis1: '個人', axis2: null, value: 3 },
      { axis1: '団体', axis2: null, value: 3 },
    ])
  })

  it('同じ部屋タイプコードは登録前後・大文字小文字で分けない', () => {
    const typed = [
      r({ roomTypeCode: 'std', roomType: null, rooms: 1 }),
      r({ roomTypeCode: 'STD', roomType: { name: 'スタンダード', code: 'STD' }, rooms: 2 }),
    ]
    const res = aggregateFree(typed, { axis1: 'roomType', metric: 'rooms' }, start, end, () => 10)
    expect(res.axis1Values).toEqual(['スタンダード（STD）'])
    expect(res.rows).toEqual([{ axis1: 'スタンダード（STD）', axis2: null, value: 3 }])
  })

  it('部屋タイプの稼働率は全客室ではなくそのタイプの室数で割り、不明なら出さない', () => {
    const day = d('2026-12-07')
    const next = d('2026-12-08')
    const typed = [
      r({ checkInDate: day, roomTypeCode: 'STD', roomType: { name: 'スタンダード', code: 'STD' }, rooms: 8 }),
      r({ checkInDate: day, roomTypeCode: 'UNREGISTERED', roomType: null, rooms: 5 }),
    ]
    const res = aggregateFree(typed, { axis1: 'roomType', metric: 'occupancy' }, day, next, () => 100, (code) => (code === 'STD' ? 10 : null))
    expect(res.rows).toEqual([
      { axis1: 'スタンダード（STD）', axis2: null, value: 80 },
      { axis1: 'UNREGISTERED', axis2: null, value: null },
    ])
  })
})
