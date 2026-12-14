import { describe, it, expect, vi, beforeEach } from "vitest"
import { render, screen } from "@testing-library/react"

import { RoomTypeAnalysisSection } from "@/components/analysis/room-type-analysis-section"

const mocks = vi.hoisted(() => ({ roomTypeBreakdown: vi.fn(), segmentCurves: vi.fn() }))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { roomTypeBreakdown: mocks.roomTypeBreakdown, segmentCurves: mocks.segmentCurves } }
  it("予約が取消済みでも積み上がりがあれば空状態にしない", async () => {
    mocks.roomTypeBreakdown.mockResolvedValue({
      hotelId: "hotel-a",
      year: 2026,
      month: 8,
      actualDays: 31,
      source: "reservations",
      roomTypes: [
        {
          roomTypeId: "t1",
          name: "スタンダード",
          code: "STD",
          count: 10,
          soldRooms: 0,
          revenue: 0,
          adr: null,
          occupancy: 0,
          revenueShare: 0,
          roomsShare: 0,
          lastYearSoldRooms: null,
          lastYearRevenue: null,
          revenueYoy: null,
        },
      ],
    })
    mocks.segmentCurves.mockResolvedValue({
      by: "roomType",
      reservations: 1,
      segments: [{ key: "t1", roomNights: 0, revenue: 0, curve: [{ lead: 30, rooms: 2, lastYear: null }, { lead: 0, rooms: 0, lastYear: null }] }],
    })
    render(<RoomTypeAnalysisSection targetPeriod="2026-08" />)

    expect(await screen.findByTestId("room-type-composition-table")).toBeTruthy()
    expect(screen.queryByText(/部屋タイプ別の実績はまだありません/)).toBeNull()
  })
})
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ hotelId: "hotel-a" }) }))
vi.mock("@/components/app-state-provider", () => ({
  usePeriod: () => ({ periodMonth: "2026-09", setPeriodMonth: vi.fn() }),
}))
vi.mock("recharts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("recharts")>()
  return { ...actual, ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div style={{ width: 400, height: 200 }}>{children}</div> }
  it("予約が取消済みでも積み上がりがあれば空状態にしない", async () => {
    mocks.roomTypeBreakdown.mockResolvedValue({
      hotelId: "hotel-a",
      year: 2026,
      month: 8,
      actualDays: 31,
      source: "reservations",
      roomTypes: [
        {
          roomTypeId: "t1",
          name: "スタンダード",
          code: "STD",
          count: 10,
          soldRooms: 0,
          revenue: 0,
          adr: null,
          occupancy: 0,
          revenueShare: 0,
          roomsShare: 0,
          lastYearSoldRooms: null,
          lastYearRevenue: null,
          revenueYoy: null,
        },
      ],
    })
    mocks.segmentCurves.mockResolvedValue({
      by: "roomType",
      reservations: 1,
      segments: [{ key: "t1", roomNights: 0, revenue: 0, curve: [{ lead: 30, rooms: 2, lastYear: null }, { lead: 0, rooms: 0, lastYear: null }] }],
    })
    render(<RoomTypeAnalysisSection targetPeriod="2026-08" />)

    expect(await screen.findByTestId("room-type-composition-table")).toBeTruthy()
    expect(screen.queryByText(/部屋タイプ別の実績はまだありません/)).toBeNull()
  })
})

describe("RoomTypeAnalysisSection", () => {
  beforeEach(() => {
    mocks.roomTypeBreakdown.mockReset()
    mocks.segmentCurves.mockReset()
    mocks.segmentCurves.mockResolvedValue({ by: "roomType", reservations: 0, segments: [] })
  })

  it("室数が無くても売上だけの実績は空状態にしない", async () => {
    mocks.roomTypeBreakdown.mockResolvedValue({
      hotelId: "hotel-a",
      year: 2026,
      month: 8,
      actualDays: 1,
      source: "daily",
      roomTypes: [
        {
          roomTypeId: "t1",
          name: "スタンダード",
          code: "STD",
          count: 10,
          soldRooms: null,
          revenue: 100_000,
          adr: null,
          occupancy: null,
          revenueShare: 100,
          roomsShare: null,
          lastYearSoldRooms: null,
          lastYearRevenue: null,
          revenueYoy: null,
        },
      ],
    })
    render(<RoomTypeAnalysisSection targetPeriod="2026-08" />)

    expect(await screen.findByTestId("room-type-composition-table")).toBeTruthy()
    expect(screen.queryByText(/部屋タイプ別の実績はまだありません/)).toBeNull()
  })

  it("月次の正の指標が無くても、実績日があれば空状態にしない", async () => {
    mocks.roomTypeBreakdown.mockResolvedValue({
      hotelId: "hotel-a",
      year: 2026,
      month: 8,
      actualDays: 1,
      source: "daily",
      roomTypes: [
        {
          roomTypeId: "t1",
          name: "スタンダード",
          code: "STD",
          count: 10,
          soldRooms: null,
          revenue: 0,
          adr: null,
          occupancy: null,
          revenueShare: 0,
          roomsShare: null,
          lastYearSoldRooms: null,
          lastYearRevenue: null,
          revenueYoy: null,
        },
      ],
    })
    render(<RoomTypeAnalysisSection targetPeriod="2026-08" />)

    expect(await screen.findByTestId("room-type-composition-table")).toBeTruthy()
    expect(screen.queryByText(/部屋タイプ別の実績はまだありません/)).toBeNull()
  })

  it("予約明細に部屋タイプが無く登録タイプが全部0なら空状態を出す", async () => {
    mocks.roomTypeBreakdown.mockResolvedValue({
      hotelId: "hotel-a",
      year: 2026,
      month: 8,
      actualDays: 31,
      source: "reservations",
      roomTypes: [
        {
          roomTypeId: "t1",
          name: "スタンダード",
          code: "STD",
          count: 10,
          soldRooms: 0,
          revenue: 0,
          adr: null,
          occupancy: 0,
          revenueShare: 0,
          roomsShare: 0,
          lastYearSoldRooms: null,
          lastYearRevenue: null,
          revenueYoy: null,
        },
      ],
    })
    render(<RoomTypeAnalysisSection targetPeriod="2026-08" />)

    expect(await screen.findByText(/部屋タイプ別の実績はまだありません/)).toBeTruthy()
    expect(screen.queryByTestId("room-type-composition-table")).toBeNull()
  })

  it("予約が取消済みでも積み上がりがあれば空状態にしない", async () => {
    mocks.roomTypeBreakdown.mockResolvedValue({
      hotelId: "hotel-a",
      year: 2026,
      month: 8,
      actualDays: 31,
      source: "reservations",
      roomTypes: [
        {
          roomTypeId: "t1",
          name: "スタンダード",
          code: "STD",
          count: 10,
          soldRooms: 0,
          revenue: 0,
          adr: null,
          occupancy: 0,
          revenueShare: 0,
          roomsShare: 0,
          lastYearSoldRooms: null,
          lastYearRevenue: null,
          revenueYoy: null,
        },
      ],
    })
    mocks.segmentCurves.mockResolvedValue({
      by: "roomType",
      reservations: 1,
      segments: [{ key: "t1", roomNights: 0, revenue: 0, curve: [{ lead: 30, rooms: 2, lastYear: null }, { lead: 0, rooms: 0, lastYear: null }] }],
    })
    render(<RoomTypeAnalysisSection targetPeriod="2026-08" />)

    expect(await screen.findByTestId("room-type-composition-table")).toBeTruthy()
    expect(screen.queryByText(/部屋タイプ別の実績はまだありません/)).toBeNull()
  })
})
