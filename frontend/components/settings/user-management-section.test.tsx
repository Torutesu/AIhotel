import { describe, it, expect, vi } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { UserManagementSection } from "./user-management-section"

const mocks = vi.hoisted(() => ({
  role: "PLATFORM_ADMIN",
  manual: vi.fn().mockResolvedValue({ emailSent: false, temporaryPassword: "temporary-test-only" }),
  normal: vi.fn(),
}))
vi.mock("@/components/auth-provider", () => ({
  useAuth: () => ({ user: { role: mocks.role, id: "actor" }, hotelId: "h", hotels: [{ id: "h", name: "施設" }] }),
}))
vi.mock("@/hooks/use-api-query", () => ({
  useApiQuery: () => ({ data: [{ id: "u", role: "OPERATOR", name: "対象", email: "user@example.test", hotelId: "h", isActive: true }] }),
}))
vi.mock("@/lib/api", async (original) => ({
  ...await original<typeof import("@/lib/api")>(),
  api: { resetUserPasswordManually: mocks.manual, resetUserPassword: mocks.normal },
}))

describe("一時パスワード", () => {
  it("手渡しは別APIで発行し、閉じると結果を消して次はメールに戻る", async () => {
    mocks.role = "PLATFORM_ADMIN"
    render(<UserManagementSection />)
    fireEvent.click(screen.getByText("一時パスワード"))
    fireEvent.click(screen.getByRole("checkbox", { name: /メールを送らずに発行/ }))
    fireEvent.click(screen.getByText("画面に表示して発行"))
    expect(await screen.findByText("temporary-test-only")).toBeTruthy()
    expect(mocks.manual).toHaveBeenCalledWith("u", "h")
    expect(mocks.normal).not.toHaveBeenCalled()
    fireEvent.keyDown(document, { key: "Escape" })
    expect(screen.queryByText("temporary-test-only")).toBeNull()
    fireEvent.click(screen.getByText("一時パスワード"))
    expect(screen.getByText("メールで送信")).toBeTruthy()
  })
  it("施設管理者には手渡しを表示しない", () => {
    mocks.role = "ADMIN"
    render(<UserManagementSection />)
    fireEvent.click(screen.getByText("一時パスワード"))
    expect(screen.queryByText("メールを送らずに発行")).toBeNull()
  })
})
