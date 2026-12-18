import { render, screen } from "@testing-library/react"
import { expect, it } from "vitest"
import { mockDashboardKpi } from "@/lib/api/demo-data"
import { mockBookingCurveDetail } from "@/lib/api/demo-revenue"
import { SegmentAdrCard } from "./segment-adr-card"
import { buildMonthlyBcRows } from "./booking-curve-month-card"

it("デモの3指標と団体の内訳、グラフの値が揃う", () => {
  const data = mockDashboardKpi("h", 2025, 6).segmentAdr!
  render(<SegmentAdrCard data={data} />)
  for (const label of ["個人ADR", "団体ADR", "トータルADR", "一般団体"]) expect(screen.getByText(label)).toBeInTheDocument()
  expect(data.total.roomNights).toBe(data.individual.roomNights + data.group.roomNights)
  expect(data.total.roomRevenue).toBe(data.individual.roomRevenue! + data.group.roomRevenue!)
  expect(screen.getByText(/100.0%/)).toBeInTheDocument()
  const last = buildMonthlyBcRows(mockBookingCurveDetail("h", "2025-06-05")).at(-1)!
  expect(last.individualAdr).toBeGreaterThan(last.adr!)
  expect(last.groupAdr).toBeLessThan(last.adr!)
})

it("区分未確認を個人に含めず、ゼロ円と欠損を区別する", () => {
  const missing = { roomNights: 0, adr: null }
  render(<SegmentAdrCard data={{ individual: missing, group: missing, total: { roomNights: 2, adr: 0 },
    unknownRoomNights: 2, unpricedRoomNights: 1, groupTypes: [] }} />)
  expect(screen.getByText("¥0")).toBeInTheDocument()
  expect(screen.getAllByText("—")).toHaveLength(2)
  expect(screen.getByText(/区分未確認の2室泊/)).toBeInTheDocument()
})
