import { afterEach, describe, expect, it, vi } from "vitest"
import { mockDashboardKpi, mockKpiSnapshots } from "./demo-data"
afterEach(()=>vi.useRealTimers())
describe("demo snapshots match the actual API's actuals semantics",()=>{
 it("never compares full-month forecasts with month-to-date actuals",()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-02T12:00:00+09:00"))
  const snapshots=mockKpiSnapshots("hotel",2026,12)
  const {summary}=mockDashboardKpi("hotel",2026,12)
  expect(snapshots).toHaveLength(2)
  expect(snapshots.at(-1)).toMatchObject({revenue:summary.roomRevenue,soldRooms:summary.soldRooms,adr:summary.adr,occupancy:summary.occupancyRate})
  expect(snapshots[0].revenue).toBeLessThan(summary.roomRevenue!)
  expect(mockKpiSnapshots("hotel",2027,1)).toEqual([])
 })
})
