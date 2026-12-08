// 在庫表のデモデータ（デモモードでバックエンドに繋がらないときだけ使う。日付から決まる）

import { createSeededRandom } from "@/lib/format"
import type { InventoryGroupFigures, InventoryResponse } from "./types"

const DAY_MS = 86_400_000
const ROOM_TYPES = [
  { id: "demo-std", code: "STD", name: "スタンダード", share: 0.6 },
  { id: "demo-dx", code: "DX", name: "デラックス", share: 0.3 },
  { id: "demo-ste", code: "STE", name: "スイート", share: 0.1 },
]
const GROUP_TYPES = ["一般団体", "AGT団体", "AGT企画団体", "修学旅行"]

export function mockInventory(totalRooms: number, start: string, days: number, compareDays: number, weekendDays = [5, 6]): InventoryResponse {
  const roomTypes = ROOM_TYPES.map((t) => ({ id: t.id, code: t.code, name: t.name, count: Math.round(totalRooms * t.share) }))
  const total = roomTypes.reduce((a, t) => a + t.count, 0)
  const startMs = new Date(`${start}T00:00:00Z`).getTime()
  const rows = Array.from({ length: days }, (_, i) => {
    const date = new Date(startMs + i * DAY_MS)
    const dow = date.getUTCDay()
    const weekend = weekendDays.includes(dow)
    const rng = createSeededRandom(date.getUTCFullYear() * 10000 + (date.getUTCMonth() + 1) * 100 + date.getUTCDate())
    const types = roomTypes.map((t) => {
      const occ = Math.min(0.97, Math.max(0.25, (weekend ? 0.84 : 0.62) - i * 0.012 + (rng() - 0.5) * 0.1))
      const outOfOrder = rng() > 0.8 ? 1 + Math.floor(rng() * 2) : 0
      const remaining = Math.max(0, Math.round(t.count * (1 - occ)) - outOfOrder)
      const before = Math.min(t.count - outOfOrder, remaining + Math.round(t.count * (0.004 + rng() * 0.012) * compareDays))
      return { id: t.id, remaining, diff: remaining - before, outOfOrder }
    })
    const segments: Record<string, InventoryGroupFigures> = {}
    for (const [gi, key] of GROUP_TYPES.entries()) {
      const booked = rng() > (gi === 0 ? 0.45 : 0.75) ? Math.round(totalRooms * (0.01 + rng() * 0.04)) : 0
      const wash = Math.round(booked * (gi === 2 ? 0.25 : rng() * 0.12))
      segments[key] = { booked, wash, expected: booked - wash }
    }
    const group = Object.values(segments).reduce(
      (a, s) => ({ booked: a.booked + s.booked, wash: a.wash + s.wash, expected: a.expected + s.expected }),
      { booked: 0, wash: 0, expected: 0 },
    )
    const totalRemaining = types.reduce((a, t) => a + t.remaining, 0)
    const totalOutOfOrder = types.reduce((a, t) => a + t.outOfOrder, 0)
    return {
      date: date.toISOString().slice(0, 10),
      dow,
      types,
      unassignedBooked: 0,
      totalRemaining,
      totalDiff: types.reduce((a, t) => a + t.diff, 0),
      totalOutOfOrder,
      individualBooked: Math.max(0, total - totalRemaining - totalOutOfOrder - group.booked),
      group,
      segments,
      sellable: totalRemaining + group.wash,
    }
  })
  const compare = new Date(Date.now() - compareDays * DAY_MS).toISOString().slice(0, 10)
  return { start, days, compareDays, compareDate: compare, roomTypes, totalRooms: total, hasReservations: true, groupTypes: GROUP_TYPES, washRates: { AGT企画団体: 0.25 }, rows }
}
