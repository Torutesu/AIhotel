import { describe, expect, it } from "vitest"

import { attachCurves, segmentCurveCandidates, topWithOthers, type CompositionRow } from "./composition-view"

const row = (key: string, soldRooms: number | null): CompositionRow => ({
  key,
  name: key,
  soldRooms,
  occupancy: null,
  adr: null,
  guestUnitPrice: null,
  revenue: (soldRooms ?? 0) * 10000,
  revenueShare: null,
  roomsShare: null,
  dor: null,
  avgNights: null,
  yoy: null,
})
const curve = (rooms: number) => [
  { lead: 30, rooms: rooms / 2, lastYear: null },
  { lead: 0, rooms, lastYear: null },
]

describe("attachCurves", () => {
  it("区分の値で積み上がりを付け、予約明細に無い区分は 0 の線にする。明細が無ければ付けない（サンプルのまま）", () => {
    const rows = attachCurves([row("楽天", 10), row("公式", 4)], { reservations: 3, segments: [{ key: "楽天", curve: curve(10) }] })
    expect(rows[0].curve).toEqual(curve(10))
    expect(rows[1].curve).toEqual([
      { lead: 30, rooms: 0, lastYear: null },
      { lead: 0, rooms: 0, lastYear: null },
    ])
    expect(attachCurves([row("楽天", 10)], { reservations: 0, segments: [] })[0].curve).toBeUndefined()
  })

  it("その他にまとめるときは積み上がりも足す", () => {
    const rows = attachCurves([row("a", 10), row("b", 6), row("c", 2)], {
      reservations: 3,
      segments: [
        { key: "a", curve: curve(10) },
        { key: "b", curve: curve(6) },
        { key: "c", curve: curve(2) },
      ],
    })
    const merged = topWithOthers(rows, 1, "社")
    expect(merged[1].curve).toEqual(curve(8))
  })

  it("予約明細のカーブがある区分は、月間販売室数が不明でも選べる", () => {
    const withCurve = { ...row("売上だけ", null), curve: curve(4) }
    const zeroCurve = { ...row("明細なし", null), curve: curve(0) }
    const lastYearOnly = { ...row("前年だけ", null), curve: [{ lead: 0, rooms: 0, lastYear: 4 }] }
    expect(segmentCurveCandidates([withCurve, zeroCurve, lastYearOnly, row("実績なし", 0)])).toEqual([withCurve, lastYearOnly])
  })
})
