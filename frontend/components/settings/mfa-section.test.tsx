import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

import { MfaSection } from "@/components/settings/mfa-section"

const mocks = vi.hoisted(() => ({
  mfaStatus: vi.fn(),
  startMfaSetup: vi.fn(),
  enableMfa: vi.fn(),
  disableMfa: vi.fn(),
  regenerateRecoveryCodes: vi.fn(),
}))

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>()
  return { ...actual, api: mocks }
})
vi.mock("qrcode", () => ({ default: { toDataURL: () => Promise.resolve("data:image/png;base64,AAAA") } }))
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const off = { available: true, enabled: false, enabledAt: null, recoveryCodesRemaining: 0 }
const on = { available: true, enabled: true, enabledAt: "2026-12-09T00:00:00Z", recoveryCodesRemaining: 10 }

describe("MfaSection（21-3・23-2）", () => {
  beforeEach(() => Object.values(mocks).forEach((m) => m.mockReset()))

  it("サーバーに鍵が無い環境では使えないと出し、設定を始めさせない", async () => {
    mocks.mfaStatus.mockResolvedValue({ ...off, available: false })
    render(<MfaSection />)
    expect(await screen.findByText(/この環境では多要素認証を使えません/)).toBeTruthy()
    expect(screen.queryByRole("button", { name: "設定を始める" })).toBeNull()
  })

  it("QR コードと鍵を出し、パスワードとコードで有効にすると回復コードを1回だけ見せる", async () => {
    mocks.mfaStatus.mockResolvedValueOnce(off).mockResolvedValue(on)
    mocks.startMfaSetup.mockResolvedValue({ secret: "ABCDEFGHABCDEFGH", otpauthUri: "otpauth://totp/x?secret=ABCDEFGHABCDEFGH" })
    mocks.enableMfa.mockResolvedValue({ recoveryCodes: ["aaaa-bbbb", "cccc-dddd"] })
    render(<MfaSection />)

    fireEvent.click(await screen.findByRole("button", { name: "設定を始める" }))
    expect((await screen.findByLabelText("セットアップキー")).textContent).toBe("ABCD EFGH ABCD EFGH")
    expect(await screen.findByAltText("認証アプリに読ませる QR コード")).toBeTruthy()

    fireEvent.change(screen.getByLabelText("2. パスワード"), { target: { value: "Secret123!" } })
    fireEvent.change(screen.getByLabelText(/6桁のコード/), { target: { value: "123456" } })
    fireEvent.click(screen.getByRole("button", { name: "有効にする" }))
    await waitFor(() => expect(mocks.enableMfa).toHaveBeenCalledWith("Secret123!", "123456"))
    const list = await screen.findByRole("list", { name: "回復コード" })
    expect(list.textContent).toContain("aaaa-bbbb")
    fireEvent.click(screen.getByRole("button", { name: "控えました" }))
    await waitFor(() => expect(screen.queryByRole("list", { name: "回復コード" })).toBeNull())
    expect(await screen.findByText(/回復コードの残り 10 個/)).toBeTruthy()
  })

  it("無効にするにはパスワードとコードを送り、誤りはダイアログに出す", async () => {
    mocks.mfaStatus.mockResolvedValue(on)
    const { ApiClientError } = await import("@/lib/api")
    mocks.disableMfa.mockRejectedValueOnce(new ApiClientError(400, "確認コードが正しくありません"))
    render(<MfaSection />)

    fireEvent.click(await screen.findByRole("button", { name: "無効にする" }))
    fireEvent.change(screen.getByLabelText("パスワード"), { target: { value: "Secret123!" } })
    fireEvent.change(screen.getByLabelText("確認コードか回復コード"), { target: { value: "000000" } })
    fireEvent.click(screen.getAllByRole("button", { name: "無効にする" }).at(-1)!)
    expect((await screen.findByRole("alert")).textContent).toBe("確認コードが正しくありません")
    expect(mocks.disableMfa).toHaveBeenCalledWith("Secret123!", "000000")
  })
})
