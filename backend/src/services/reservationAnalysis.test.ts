import { describe, expect, it } from 'vitest'
import { aggregateBookingWindows, cancelAndNoShowRates, aggregateGuestCounts, aggregateStayDateCurve, aggregateStayMonthCurve, type ReservationRecord } from './reservationAnalysis.js'

// 予約明細の集計（D-13）: 対象月の泊をリードタイム・利用人数で分ける
const d = (s: string) => new Date(`${s}T00:00:00Z`)
const r = (over: Partial<ReservationRecord>): ReservationRecord => ({
  bookedDate: d('2026-11-01'),
  checkInDate: d('2026-12-10'),
  nights: 1,
  rooms: 1,
  guests: 2,
  revenue: 20000,
  cancelledDate: null,
  ...over,
})
const month = { start: d('2026-12-01'), end: d('2027-01-01'), totalRooms: 10 }

describe('aggregateBookingWindows', () => {
  const rows = [
    r({ bookedDate: d('2026-12-10') }), // 当日
    r({ bookedDate: d('2026-12-08'), rooms: 2, revenue: 50000, guests: 4 }), // 1-3日前
    r({ bookedDate: d('2026-11-01'), checkInDate: d('2026-12-30'), nights: 3, revenue: 60000 }), // 46-60日前。12/30・12/31 の2泊だけが対象月
    r({ bookedDate: d('2026-12-07'), cancelledDate: d('2026-12-09') }), // 1-3日前のキャンセル
  ]
  const result = aggregateBookingWindows({ rows, lastYearRows: [], ...month })

  it('リードタイム別に販売室数・ADR・構成比・CXL率を出し、月をまたぐ連泊は対象月の泊だけを数える', () => {
    const sameDay = result.bookings.find((b) => b.window === '当日')!
    expect(sameDay).toMatchObject({ soldRooms: 1, adr: 20000, dor: 2, cancelRate: 0 })
    const short = result.bookings.find((b) => b.window === '1-3日前')!
    expect(short).toMatchObject({ soldRooms: 2, adr: 25000, guestUnitPrice: 12500, dor: 2 })
    expect(short.cancelRate).toBeCloseTo(33.3, 1) // 取消1室 ÷（2 + 1）
    const long = result.bookings.find((b) => b.window === '46-60日前')!
    expect(long).toMatchObject({ soldRooms: 2, revenue: 40000, avgNights: 3 })
    // 室料の構成比: 20,000 + 50,000 + 40,000 = 110,000
    expect(sameDay.revenueShare).toBeCloseTo(18.2, 1)
    expect(result.bookings.every((b) => b.yoy === null)).toBe(true) // 前年の明細が無い
  })

  it('キャンセルの表は取消の室数と構成比', () => {
    const c = result.cancels.find((x) => x.window === '1-3日前')!
    expect(c).toMatchObject({ rooms: 1, share: 100, revenue: 20000 })
  })

  it('前年同月の明細があれば前年同月比を出す', () => {
    const withLastYear = aggregateBookingWindows({
      rows,
      lastYearRows: [r({ bookedDate: d('2025-12-10'), checkInDate: d('2025-12-10'), revenue: 10000 })],
      ...month,
    })
    expect(withLastYear.bookings.find((b) => b.window === '当日')!.yoy).toBe(100)
  })

  it('前年同月比は、片方に室料が無いとき売上と室泊数を比べず室泊数どうしで出す', () => {
    const currentRows = [r({ bookedDate: d('2026-12-10'), revenue: 20000 })]
    const unpricedLastYear = aggregateBookingWindows({
      rows: currentRows,
      lastYearRows: [r({ bookedDate: d('2025-12-10'), checkInDate: d('2025-12-10'), revenue: null })],
      ...month,
    })
    expect(unpricedLastYear.bookings.find((b) => b.window === '当日')!.yoy).toBe(0)

    const unpricedCurrent = aggregateBookingWindows({
      rows: currentRows.map((row) => ({ ...row, revenue: null })),
      lastYearRows: [r({ bookedDate: d('2025-12-10'), checkInDate: d('2025-12-10'), revenue: 10000 })],
      ...month,
    })
    expect(unpricedCurrent.bookings.find((b) => b.window === '当日')!.yoy).toBe(0)
  })
})

describe('aggregateGuestCounts', () => {
  it('1室あたりの人数で分け、区分ごとに月の予約の積み上がりを出す', () => {
    const result = aggregateGuestCounts({
      rows: [
        r({ guests: 1 }),
        r({ guests: 4, rooms: 2, bookedDate: d('2026-12-01') }),
        r({ guests: null }),
      ],
      lastYearRows: [],
      ...month,
    })
    const names = result.segments.map((s) => s.name)
    expect(names).toEqual(['1名', '2名', '3名', '4名以上', '人数不明'])
    expect(result.segments.find((s) => s.name === '2名')).toMatchObject({ soldRooms: 2, dor: 2 })
    const one = result.segments.find((s) => s.name === '1名')!
    // 11/1 に予約 → 12/10 の30日前（11/10）にはもう入っている。当日予約の 2名 は 30日前には無い
    expect(one.curve.find((c) => c.lead === 30)?.rooms).toBe(1)
    expect(result.segments.find((s) => s.name === '2名')!.curve.find((c) => c.lead === 30)?.rooms).toBe(0)
  })

  it('利用人数別の前年同月比も、片方に室料が無ければ室泊数どうしで出す', () => {
    const result = aggregateGuestCounts({
      rows: [r({ guests: 2, revenue: 20000 })],
      lastYearRows: [r({ bookedDate: d('2025-12-01'), checkInDate: d('2025-12-10'), guests: 2, revenue: null })],
      ...month,
    })
    expect(result.segments.find((s) => s.name === '2名')!.yoy).toBe(0)
  })
})

describe('aggregateStayDateCurve（宿泊日のカーブの系列）', () => {
  const date = d('2026-12-10')
  const rows = [
    r({ bookedDate: d('2026-11-30'), rooms: 2, revenue: 40000, guests: 2 }), // 10日前・1名×2室
    r({ bookedDate: d('2026-12-08'), checkInDate: d('2026-12-09'), nights: 2, revenue: 60000, guests: 2 }), // 2日前・1泊3万円
    r({ bookedDate: d('2026-11-01'), cancelledDate: d('2026-12-05') }), // 5日前に取消
    r({ bookedDate: d('2026-12-01'), checkInDate: d('2026-12-11') }), // 別の日
  ]
  const lastYear = [r({ bookedDate: d('2025-12-01'), checkInDate: d('2025-12-11') })] // 364日前（同じ曜日）
  const result = aggregateStayDateCurve(rows, lastYear, date)
  const at = (n: number) => result.points.find((p) => p.daysBefore === n)!

  it('残日数ごとに予約済み・未取消の室数を数え、取消は取消日から外す', () => {
    expect(result.reservations).toBe(3)
    expect(at(40)).toMatchObject({ rooms: 0 })
    expect(at(39)).toMatchObject({ rooms: 1 })
    expect(at(10)).toMatchObject({ rooms: 3 })
    expect(at(5)).toMatchObject({ rooms: 2 })
    expect(at(0)).toMatchObject({ rooms: 3 })
  })

  it('ADR は1泊あたりの室料、利用人数は1室あたりで分け、前年は364日前', () => {
    expect(at(0).adr).toBe(Math.round((40000 + 30000) / 3))
    expect(at(0).segments['1名']).toEqual({ rooms: 2, adr: 20000 })
    expect(at(0).segments['2名']).toEqual({ rooms: 1, adr: 30000 })
    expect(at(0).lastYearRooms).toBe(1)
    expect(at(30).adr).toBe(20000)
    expect(aggregateStayDateCurve(rows, [], date).points[0].lastYearRooms).toBeNull()
    // 未来の時点は作らない（今日が宿泊日の3日前なら、残日数3日まで）
    expect(aggregateStayDateCurve(rows, [], date, 3).points.at(-1)?.daysBefore).toBe(3)
  })
})

describe('aggregateStayMonthCurve（月単位のブッキングカーブ）', () => {
  const rows = [
    r({ bookedDate: d('2026-08-15'), checkInDate: d('2026-12-10'), rooms: 2 }), // 4か月前の月に予約
    r({ bookedDate: d('2026-11-20'), checkInDate: d('2026-12-05') }), // 前月
    r({ bookedDate: d('2026-12-03'), checkInDate: d('2026-12-20'), nights: 2 }), // 宿泊月の中
    r({ bookedDate: d('2026-10-01'), checkInDate: d('2026-12-15'), cancelledDate: d('2026-12-20') }), // 泊のあとの取消は関係ない
  ]
  const result = aggregateStayMonthCurve(rows, [], d('2026-12-01'), d('2027-01-01'), d('2027-02-01'))
  const k = (n: number) => result.points.find((p) => p.monthsBefore === n)!

  it('残月数ごとの累積と、その月に入った室数', () => {
    expect(result.points.map((p) => p.monthsBefore)).toEqual([6, 5, 4, 3, 2, 1, 0])
    // 残月数 k の時点 = 宿泊月の1日の (k-1) か月前の1日（k=1 は 12/1、k=4 は 9/1）
    expect(k(5).cumulative).toBe(0) // 8/1 時点ではまだ
    expect(k(4)).toMatchObject({ cumulative: 2, monthly: 2 }) // 9/1 時点（8月に入った2室）
    expect(k(3)).toMatchObject({ cumulative: 3, monthly: 1 }) // 10/1 時点（10/1 の予約を含む）
    expect(k(1)).toMatchObject({ cumulative: 4, monthly: 1 }) // 12/1 時点
    expect(k(0)).toMatchObject({ cumulative: 6, monthly: 2 }) // 月末: 12/3 の2泊。泊のあとの取消は数えたまま
    expect(k(0).lastYearCumulative).toBeNull()
    expect(k(0).segments).toMatchObject({ '1名': 2, '2名': 4 }) // 2室2名は1室1名
  })
})

describe('予約の積み上がりは今日より後の時点を出さない（今の予約を結果と見せない）', () => {
  it('月単位: 12/31 に3月を開くと、1/1 以降の時点は null。前年は最後まで出す', () => {
    const rows = [r({ bookedDate: d('2026-11-10'), checkInDate: d('2027-03-10') })]
    const lastYear = [r({ bookedDate: d('2025-11-10'), checkInDate: d('2026-03-10') }), r({ bookedDate: d('2026-02-20'), checkInDate: d('2026-03-12') })]
    const { points } = aggregateStayMonthCurve(rows, lastYear, d('2027-03-01'), d('2027-04-01'), d('2026-12-31'))
    expect(points.map((p) => p.cumulative)).toEqual([0, 0, 1, null, null, null, null])
    expect(points.at(-1)).toMatchObject({ monthly: null, lastYearCumulative: 2, segments: { '1名': null } })
  })

  it('利用人数別: 月のすべての泊でその残日数に達するまで null', () => {
    const result = aggregateGuestCounts({ rows: [r({ bookedDate: d('2026-08-01'), checkInDate: d('2027-01-10') })], lastYearRows: [], start: d('2027-01-01'), end: d('2027-02-01'), totalRooms: 10, today: d('2026-12-31') })
    const curve = result.segments.find((s) => s.soldRooms > 0)!.curve
    expect(curve.find((p) => p.lead === 45)?.rooms).toBe(1)
    expect(curve.filter((p) => p.lead <= 30).every((p) => p.rooms === null)).toBe(true)
  })
})

describe('aggregateSegmentCurves（チャネル・部屋タイプごとの月の積み上がり）', () => {
  it('区分ごとに対象月の室泊・売上と、残日数ごとの予約済みの室数を出す', async () => {
    const { aggregateSegmentCurves, SEGMENT_CURVE_LEADS } = await import('./reservationAnalysis.js')
    const d = (s: string) => new Date(`${s}T00:00:00Z`)
    const row = (channel: string, booked: string, checkIn: string, nights: number, cancelled: string | null = null) => ({
      bookedDate: d(booked), checkInDate: d(checkIn), nights, rooms: 1, guests: 2, revenue: 10000 * nights, cancelledDate: cancelled ? d(cancelled) : null, channel,
    })
    const rows = [
      row('楽天', '2026-11-01', '2026-12-10', 2),
      row('楽天', '2026-12-08', '2026-12-10', 1),
      row('公式', '2026-11-20', '2026-12-31', 2), // 12月は1泊ぶん
      row('公式', '2026-11-01', '2026-12-05', 1, '2026-11-30'),
    ]
    const { segments, reservations } = aggregateSegmentCurves(
      { rows, lastYearRows: [], start: d('2026-12-01'), end: d('2027-01-01'), today: d('2027-02-01') },
      (r) => r.channel
    )
    expect(reservations).toBe(4)
    const rakuten = segments.find((s) => s.key === '楽天')!
    expect(rakuten).toMatchObject({ roomNights: 3, revenue: 30000 })
    const at = (lead: number) => rakuten.curve[SEGMENT_CURVE_LEADS.indexOf(lead)]
    expect(at(0).rooms).toBe(3)
    expect(at(7).rooms).toBe(2) // 12/8 の予約はまだ
    expect(at(0).lastYear).toBeNull()
    expect(segments.find((s) => s.key === '公式')).toMatchObject({ roomNights: 1 })
  })

  it('室料の無い予約を revenueRoomNights の分母に入れない', async () => {
    const { aggregateSegmentCurves } = await import('./reservationAnalysis.js')
    const d = (s: string) => new Date(`${s}T00:00:00Z`)
    const row = (revenue: number | null) => ({
      bookedDate: d('2026-11-01'), checkInDate: d('2026-12-10'), nights: 1, rooms: 1, guests: 2, revenue, cancelledDate: null, channel: '楽天',
    })
    const { segments } = aggregateSegmentCurves(
      { rows: [row(10000), row(null)], lastYearRows: [], start: d('2026-12-01'), end: d('2027-01-01'), today: d('2027-02-01') },
      (r) => r.channel
    )
    expect(segments[0]).toMatchObject({ roomNights: 2, revenue: 10000, revenueRoomNights: 1 })
  })
})

describe('aggregateStayDateBreakdowns（宿泊日の団体・部屋タイプ別）', () => {
  it('残日数ごとの団体の室数と、部屋タイプ別の室数・ADR を出す', async () => {
    const { aggregateStayDateBreakdowns } = await import('./reservationAnalysis.js')
    const d = (s: string) => new Date(`${s}T00:00:00Z`)
    const base = { nights: 1, guests: 2, cancelledDate: null, checkInDate: d('2026-12-20') }
    const rows = [
      { ...base, bookedDate: d('2026-12-01'), rooms: 5, revenue: 100000, segment: 'GROUP' as const, roomTypeId: 'TWN' },
      { ...base, bookedDate: d('2026-12-18'), rooms: 1, revenue: 30000, segment: 'INDIVIDUAL' as const, roomTypeId: 'TWN' },
      { ...base, bookedDate: d('2026-12-10'), rooms: 2, revenue: 50000, segment: 'INDIVIDUAL' as const, roomTypeId: null },
    ]
    const { groupRooms, roomType } = aggregateStayDateBreakdowns(rows, d('2026-12-20'), 0, [
      { id: 'TWN', name: 'ツイン' },
      { id: 'STE', name: 'スイート' },
    ])
    expect(groupRooms?.find((p) => p.daysBefore === 0)?.rooms).toBe(5)
    expect(groupRooms?.find((p) => p.daysBefore === 30)?.rooms).toBe(0)
    expect(roomType.map((s) => s.label)).toEqual(['ツイン'])
    expect(roomType[0].points.find((p) => p.daysBefore === 0)).toEqual({ daysBefore: 0, roomsBooked: 6, adr: Math.round(130000 / 6) })
    expect(roomType[0].points.find((p) => p.daysBefore === 5)).toMatchObject({ roomsBooked: 5, adr: 20000 })
  })
})

describe('cancelAndNoShowRates（表示ルール A-08）', () => {
  const start = d('2026-12-01')
  const end = d('2027-01-01')
  it('キャンセル率は取消室泊 ÷ 予約室泊、ノーショー率はノーショー室数 ÷ 到着予定の室数（今日より前の到着）', () => {
    const rows = [
      r({ checkInDate: d('2026-12-05'), nights: 2 }),
      r({ checkInDate: d('2026-12-06'), noShow: true }),
      r({ checkInDate: d('2026-12-07'), cancelledDate: d('2026-12-01') }),
      r({ checkInDate: d('2026-12-20') }), // まだ到着していない
    ]
    const res = cancelAndNoShowRates(rows, start, end, d('2026-12-10'))
    expect(res.bookedRoomNights).toBe(5)
    expect(res.cancelRate).toBe(20)
    expect(res.expectedArrivalRooms).toBe(2)
    expect(res.noShowRate).toBe(50)
  })
  it('分母が0のときは null（A-10）', () => {
    const res = cancelAndNoShowRates([r({ checkInDate: d('2026-12-20') })], start, end, d('2026-12-10'))
    expect(res.noShowRate).toBeNull()
    expect(cancelAndNoShowRates([], start, end).cancelRate).toBeNull()
  })
})
