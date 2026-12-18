import { beforeEach, describe, expect, it, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), replace: vi.fn() }) }))

import { MainLayout } from "@/components/main-layout"

const mocks = vi.hoisted(() => ({ hotelParam: "hotel-a" as string | null }))

vi.mock("@/components/auth-provider", () => ({
  useAuth: () => ({
    user: {
      id: "user-1",
      tenantId: "tenant-1",
      hotelId: "hotel-a",
      email: "manager@example.com",
      name: "マネージャー",
      role: "MANAGER",
      mustChangePassword: false,
      trial: { expiresAt: "2027-01-01T00:00:00.000Z" },
    },
    hotelId: "hotel-a",
    loading: false,
    logout: vi.fn(),
    restoreError: null,
    retryRestore: vi.fn(),
    canSwitchHotel: true,
    hotels: [
      { id: "hotel-a", name: "ホテルA" },
      { id: "hotel-b", name: "ホテルB" },
    ],
  }),
}))

vi.mock("@/components/app-state-provider", () => ({
  useAppState: () => ({
    tab: "dashboard",
    setTab: vi.fn(),
    navigate: vi.fn(),
    setPeriodMonth: vi.fn(),
    year: 2026,
    month: 12,
    hotelParam: mocks.hotelParam,
  }),
}))

vi.mock("@/components/tabs/dashboard-tab", async () => {
  const React = await import("react")
  return {
    DashboardTab: () => {
      const [entered, setEntered] = React.useState(false)
      return <button onClick={() => setEntered(true)}>{entered ? "入力済み" : "未入力"}</button>
    },
  }
})
vi.mock("@/components/tabs/pricing-tab", () => ({ PricingTab: () => <div /> }))
vi.mock("@/components/tabs/analysis-tab", () => ({ AnalysisTab: () => <div /> }))
vi.mock("@/components/tabs/reports-tab", () => ({ ReportsTab: () => <div /> }))
vi.mock("@/components/tabs/settings-tab", () => ({ SettingsTab: () => <div /> }))
vi.mock("@/components/tabs/ai-summary-tab", () => ({ AISummaryTab: () => <div /> }))
vi.mock("@/components/chat-interface", () => ({ ChatInterface: () => <div /> }))
vi.mock("@/components/demo-mode-banner", () => ({ DemoModeBanner: () => <div /> }))
vi.mock("@/components/trial-banner", () => ({ TrialBanner: () => <div /> }))
vi.mock("@/components/hotel-switcher", () => ({ HotelSwitcher: () => <div /> }))

describe("MainLayout", () => {
  beforeEach(() => {
    mocks.hotelParam = "hotel-a"
    vi.stubGlobal("matchMedia", vi.fn().mockImplementation((query: string) => ({
      matches: false,
      media: query,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })))
  })

  it("ホテルを切り替えたら本文のローカル状態を残さない", () => {
    const view = render(<MainLayout />)

    fireEvent.click(screen.getByRole("button", { name: "未入力" }))
    expect(screen.getByRole("button", { name: "入力済み" })).toBeInTheDocument()

    mocks.hotelParam = "hotel-b"
    view.rerender(<MainLayout />)

    expect(screen.getByRole("button", { name: "未入力" })).toBeInTheDocument()
  })

  it("同じホテルの再描画では本文のローカル状態を保つ", () => {
    const view = render(<MainLayout />)

    fireEvent.click(screen.getByRole("button", { name: "未入力" }))
    view.rerender(<MainLayout />)

    expect(screen.getByRole("button", { name: "入力済み" })).toBeInTheDocument()
  })
})
