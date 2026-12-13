import { describe, expect, it } from 'vitest'
import { overlapsStayRange, reservationsToCurve } from './reservationCurve.js'

// 予約明細からブッキングカーブを作る（D-13）
describe('reservationsToCurve', () => {
  const rows = [
    { bookedDate: '2026-09-01', checkInDate: '2026-12-01', nights: 2, rooms: 3 }, // 12/1・12/2 の泊
    { bookedDate: '2026-11-20', checkInDate: '2026-12-01', nights: 1, rooms: 2 },
    { bookedDate: '2026-10-01', checkInDate: '2026-12-01', nights: 1, rooms: 5, cancelledDate: '2026-11-25' }, // 11/25 に取消
    { bookedDate: '2026-11-30', checkInDate: '2026-12-02', nights: 1, rooms: 1 },
  ]
  const curve = reservationsToCurve(rows, '2026-12-01', '2026-12-02', '2026-12-08', [0, 1, 7, 30, 90])
  const at = (stayDate: string, lead: number) => curve.find((p) => p.stayDate === stayDate && p.daysBefore === lead)?.roomsBooked

  it('その時点で予約済み・未取消の室数を数える', () => {
    expect(at('2026-12-01', 90)).toBe(3) // 9/2 時点: 9/1 の3室
    expect(at('2026-12-01', 30)).toBe(8) // 11/1 時点: 3室 + 10/1 の5室（まだ取り消されていない）
    expect(at('2026-12-01', 7)).toBe(10) // 11/24 時点: 3 + 2（11/20）+ 5
    expect(at('2026-12-01', 1)).toBe(5) // 11/30 時点: 5室は 11/25 に取消
    expect(at('2026-12-01', 0)).toBe(5)
  })

  it('連泊はどの泊にも数え、範囲外の泊は作らない', () => {
    expect(at('2026-12-02', 0)).toBe(4) // 3室（連泊の2泊目）+ 1室
    expect(at('2026-12-02', 7)).toBe(3)
    expect(curve.every((p) => p.stayDate >= '2026-12-01' && p.stayDate <= '2026-12-02')).toBe(true)
  })

  it('明細の一番古い予約日より前の時点は作らない（0室と区別できないため）', () => {
    const late = reservationsToCurve([{ bookedDate: '2026-11-01', checkInDate: '2026-12-01', nights: 1, rooms: 1 }], '2026-12-01', '2026-12-01', '2026-12-08', [0, 30, 90])
    expect(late.map((p) => p.daysBefore)).toEqual([0, 30])
  })

  it('時点が今日より後の組は作らない（先の宿泊日の「0日前」を最終結果として残さない — P0-3）', () => {
    // 今日 12/8。12/10 の泊は 0日前（12/10）・1日前（12/9）がまだ来ていない
    const rows10 = [{ bookedDate: '2026-11-01', checkInDate: '2026-12-10', nights: 1, rooms: 4 }]
    const future = reservationsToCurve(rows10, '2026-12-10', '2026-12-10', '2026-12-08', [0, 1, 3, 30])
    expect(future.map((p) => [p.daysBefore, p.roomsBooked])).toEqual([
      [3, 4],
      [30, 4],
      [2, 4], // 取り込んだ日（今日 = 2日前）の時点の点も作る（節目以外の残日数でも今の予約数が分かるように）
    ])
    // 今日の時点（12/8 = 2日前）までは作る
    expect(reservationsToCurve(rows10, '2026-12-10', '2026-12-10', '2026-12-08', [2]).map((p) => p.daysBefore)).toEqual([2])
  })
})

describe('overlapsStayRange', () => {
  it('範囲のどれかの泊にかかれば true（前月から泊まり続ける予約を含む）', () => {
    expect(overlapsStayRange({ checkInDate: '2026-11-30', nights: 2 }, '2026-12-01', '2026-12-31')).toBe(true)
    expect(overlapsStayRange({ checkInDate: '2026-12-31', nights: 3 }, '2026-12-01', '2026-12-31')).toBe(true)
  })

  it('範囲の泊にかからなければ false（チェックアウトの日は泊ではない）', () => {
    expect(overlapsStayRange({ checkInDate: '2026-11-29', nights: 2 }, '2026-12-01', '2026-12-31')).toBe(false)
    expect(overlapsStayRange({ checkInDate: '2027-01-01', nights: 1 }, '2026-12-01', '2026-12-31')).toBe(false)
  })
  it('明細が0件なら、範囲内を0室の推移として作る', () => {
    const curve = reservationsToCurve([], '2026-12-01', '2026-12-02', '2026-12-08', [0, 1])
    expect(curve).toHaveLength(4)
    expect(curve.every((p) => p.roomsBooked === 0)).toBe(true)
  })

})
