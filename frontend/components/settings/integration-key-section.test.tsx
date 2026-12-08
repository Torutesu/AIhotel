import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

import { IntegrationKeySection, integrationKeyState } from "@/components/settings/integration-key-section"
import type { IntegrationKeySummary } from "@/lib/api"

// 連携キー（#141）の設定画面

const mocks = vi.hoisted(() => ({
  integrationKeys: vi.fn(),
  createIntegrationKey: vi.fn(),
  revokeIntegrationKey: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() },
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return {
    ...actual,
    api: {
      integrationKeys: mocks.integrationKeys,
      createIntegrationKey: mocks.createIntegrationKey,
      revokeIntegrationKey: mocks.revokeIntegrationKey,
    },
  }
})
vi.mock("sonner", () => ({ toast: mocks.toast }))
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ hotelId: "hotel-1" }) }))

const summary = (patch: Partial<IntegrationKeySummary> = {}): IntegrationKeySummary => ({
  id: "key-1",
  hotelId: "hotel-1",
  name: "取得PC",
  keyPrefix: "rsk_AbCd1234",
  createdByUserId: "user-1",
  expiresAt: null,
  revokedAt: null,
  lastUsedAt: null,
  lastUsedIp: null,
  createdAt: "2026-12-08T00:00:00.000Z",
  ...patch,
})

describe("integrationKeyState", () => {
  it("失効・期限切れ・有効を見分ける", () => {
    const now = new Date("2026-12-08T00:00:00Z")
    expect(integrationKeyState(summary({ revokedAt: "2026-12-01T00:00:00Z" }), now)).toBe("revoked")
    expect(integrationKeyState(summary({ expiresAt: "2026-12-07T00:00:00Z" }), now)).toBe("expired")
    expect(integrationKeyState(summary({ expiresAt: "2026-12-09T00:00:00Z" }), now)).toBe("active")
    expect(integrationKeyState(summary(), now)).toBe("active")
  })
})

describe("IntegrationKeySection", () => {
  beforeEach(() => {
    mocks.integrationKeys.mockReset()
    mocks.createIntegrationKey.mockReset()
    mocks.revokeIntegrationKey.mockReset()
  })

  it("発行すると鍵を1回だけ表示し、一覧には先頭部分だけを出す", async () => {
    mocks.integrationKeys.mockResolvedValueOnce([]).mockResolvedValue([summary()])
    mocks.createIntegrationKey.mockResolvedValue({ ...summary(), key: `rsk_AbCd1234${"x".repeat(35)}` })
    render(<IntegrationKeySection />)

    await screen.findByText("このホテルの連携キーはまだありません。")
    fireEvent.change(screen.getByLabelText("名前"), { target: { value: "取得PC" } })
    fireEvent.change(screen.getByLabelText("有効期限"), { target: { value: "90" } })
    fireEvent.click(screen.getByRole("button", { name: "発行" }))

    await waitFor(() => expect(mocks.createIntegrationKey).toHaveBeenCalledWith("hotel-1", "取得PC", 90))
    expect((await screen.findByTestId("issued-integration-key")).textContent).toContain("x".repeat(35))
    await screen.findByText("rsk_AbCd1234…")
  })

  it("名前が空なら発行できない", async () => {
    mocks.integrationKeys.mockResolvedValue([])
    render(<IntegrationKeySection />)
    await screen.findByText("このホテルの連携キーはまだありません。")
    expect((screen.getByRole("button", { name: "発行" }) as HTMLButtonElement).disabled).toBe(true)
  })

  it("有効な鍵だけ失効させられ、確認のあとで呼ぶ", async () => {
    mocks.integrationKeys.mockResolvedValue([
      summary(),
      summary({ id: "key-2", name: "古いPC", revokedAt: "2026-12-01T00:00:00Z" }),
    ])
    mocks.revokeIntegrationKey.mockResolvedValue(summary({ revokedAt: "2026-12-08T01:00:00Z" }))
    render(<IntegrationKeySection />)

    const buttons = await screen.findAllByRole("button", { name: "失効" })
    expect(buttons).toHaveLength(1)
    fireEvent.click(buttons[0])
    expect(mocks.revokeIntegrationKey).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole("button", { name: "失効させる" }))
    await waitFor(() => expect(mocks.revokeIntegrationKey).toHaveBeenCalledWith("hotel-1", "key-1"))
  })
})
