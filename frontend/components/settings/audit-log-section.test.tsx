import { describe, it, expect, vi, beforeEach } from "vitest"
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"

import { AuditLogSection } from "@/components/settings/audit-log-section"

const mocks = vi.hoisted(() => ({ auditLogs: vi.fn(), platformAuditLogs: vi.fn(), tenants: vi.fn(), user: null as { role: string } | null, hotelId: "hotel-a" as string | null }))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: { auditLogs: mocks.auditLogs, platformAuditLogs: mocks.platformAuditLogs, tenants: mocks.tenants } }
})
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ hotelId: mocks.hotelId, user: mocks.user }) }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const row = (id: string, action: string) => ({
  id,
  action,
  entity: "User",
  entityId: null,
  oldValue: null,
  newValue: null,
  ipAddress: "203.0.113.9",
  createdAt: "2026-09-23T01:00:00.000Z",
  user: { name: "山田", email: "yamada@example.com" },
})

describe("AuditLogSection（#89）", () => {
  beforeEach(() => {
    mocks.auditLogs.mockReset()
    mocks.platformAuditLogs.mockReset()
    mocks.tenants.mockReset()
    mocks.user = null
    mocks.hotelId = "hotel-a"
  })

  it("操作を日本語で表示し、続きのページを読み込める", async () => {
    mocks.auditLogs
      .mockResolvedValueOnce({ items: [row("1", "LOGIN_FAILED")], nextCursor: "1" })
      .mockResolvedValueOnce({ items: [row("2", "PASSWORD_RESET")], nextCursor: null })
    render(<AuditLogSection />)

    await waitFor(() => expect(screen.getByText("ログイン失敗")).toBeTruthy())
    fireEvent.click(screen.getByRole("button", { name: /さらに読み込む/ }))
    await waitFor(() => expect(screen.getByText("一時パスワードの発行")).toBeTruthy())
    expect(mocks.auditLogs).toHaveBeenLastCalledWith(expect.objectContaining({ hotelId: "hotel-a", cursor: "1" }))
    expect(screen.queryByRole("button", { name: /さらに読み込む/ })).toBeNull()
  })

  it("続きを読み込んでいる間に条件を変えたら、前の条件の続きを混ぜない", async () => {
    let resolveMore!: (v: unknown) => void
    mocks.auditLogs
      .mockResolvedValueOnce({ items: [row("1", "LOGIN_FAILED")], nextCursor: "1" })
      .mockReturnValueOnce(new Promise((r) => { resolveMore = r }))
      .mockResolvedValue({ items: [row("3", "LOGOUT")], nextCursor: null })
    const { container } = render(<AuditLogSection />)
    await waitFor(() => expect(screen.getByText("ログイン失敗")).toBeTruthy())
    fireEvent.click(screen.getByRole("button", { name: /さらに読み込む/ }))
    fireEvent.change(container.querySelector('input[type="date"]')!, { target: { value: "2026-12-01" } })
    await waitFor(() => expect(screen.getByText("ログアウト")).toBeTruthy())
    await act(async () => resolveMore({ items: [row("2", "PASSWORD_RESET")], nextCursor: "2" }))
    expect(screen.queryByText("一時パスワードの発行")).toBeNull()
  })

  it("運営はテナントに属さない記録と、指定したテナントの記録に切り替えられる（R-3-10）", async () => {
    mocks.user = { role: "PLATFORM_ADMIN" }
    mocks.tenants.mockResolvedValue([{ id: "tenant-x", name: "ホテル未作成テナント", code: "x", isActive: true, hotelCount: 0, userCount: 1, ipRestrictionEnabled: false }])
    mocks.auditLogs.mockResolvedValue({ items: [], nextCursor: null })
    mocks.platformAuditLogs.mockResolvedValue({ items: [row("p1", "LOGIN")], nextCursor: null })
    render(<AuditLogSection />)

    await waitFor(() => expect(mocks.auditLogs).toHaveBeenCalled())
    fireEvent.click(screen.getByRole("button", { name: "運営・テナント外" }))
    await waitFor(() => expect(mocks.platformAuditLogs).toHaveBeenCalledWith(expect.objectContaining({ tenantId: undefined })))
    await waitFor(() => expect(screen.getByText("ログイン")).toBeTruthy())

    fireEvent.click(screen.getByRole("button", { name: "テナントを指定" }))
    await waitFor(() => expect(screen.getByLabelText("テナント")).toBeTruthy())
    expect(mocks.tenants).toHaveBeenCalledWith(true)
    expect(mocks.platformAuditLogs).toHaveBeenCalledTimes(1)
  })

  it("ホテルが無い状態の運営には、最初からテナント外の記録を出す", async () => {
    mocks.user = { role: "PLATFORM_ADMIN" }
    mocks.hotelId = null
    mocks.platformAuditLogs.mockResolvedValue({ items: [row("p1", "LOGIN")], nextCursor: null })
    render(<AuditLogSection />)

    await waitFor(() => expect(mocks.platformAuditLogs).toHaveBeenCalled())
    expect(mocks.auditLogs).not.toHaveBeenCalled()
    expect(screen.queryByRole("button", { name: "このホテルのテナント" })).toBeNull()
    await waitFor(() => expect(screen.getByText("ログイン")).toBeTruthy())
  })
})
