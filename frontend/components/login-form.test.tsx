import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen, waitFor } from "@testing-library/react"

import { LoginForm } from "@/components/login-form"
import { ApiClientError } from "@/lib/api"

const mocks = vi.hoisted(() => ({ login: vi.fn() }))

vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }))
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ login: mocks.login, sessionNotice: null }) }))
vi.mock("@/components/brand-lockup", () => ({ BrandLockup: () => null }))

const mfaError = (message: string) => new ApiClientError(401, message, false, [{ field: "mfaCode", message }])

function submitPassword() {
  fireEvent.change(screen.getByLabelText("メールアドレス"), { target: { value: "a@example.com" } })
  fireEvent.change(screen.getByLabelText("パスワード"), { target: { value: "Secret123!" } })
  fireEvent.click(screen.getByRole("button", { name: "ログイン" }))
}

describe("LoginForm の多要素認証（21-3・23-2）", () => {
  beforeEach(() => mocks.login.mockReset())

  it("コードを求められたらエラーではなく確認コードの欄を出し、コードを付けてログインし直す", async () => {
    mocks.login.mockRejectedValueOnce(mfaError("確認コードを入力してください")).mockResolvedValueOnce(undefined)
    render(<LoginForm />)
    submitPassword()

    const codeInput = await screen.findByLabelText("確認コード")
    expect(screen.queryByRole("alert")).toBeNull()
    fireEvent.change(codeInput, { target: { value: " 123456 " } })
    fireEvent.click(screen.getByRole("button", { name: "確認してログイン" }))
    await waitFor(() => expect(mocks.login).toHaveBeenLastCalledWith("a@example.com", "Secret123!", "123456"))
  })

  it("コードが違えばエラーを出して入力をやり直させ、最初からもやり直せる", async () => {
    mocks.login
      .mockRejectedValueOnce(mfaError("確認コードを入力してください"))
      .mockRejectedValueOnce(mfaError("確認コードが正しくありません"))
    render(<LoginForm />)
    submitPassword()
    fireEvent.change(await screen.findByLabelText("確認コード"), { target: { value: "000000" } })
    fireEvent.click(screen.getByRole("button", { name: "確認してログイン" }))
    expect((await screen.findByRole("alert")).textContent).toBe("確認コードが正しくありません")
    expect((screen.getByLabelText("確認コード") as HTMLInputElement).value).toBe("")

    fireEvent.click(screen.getByRole("button", { name: "別のアカウントでログインする" }))
    expect(screen.getByLabelText("メールアドレス")).toBeTruthy()
    expect((screen.getByLabelText("パスワード") as HTMLInputElement).value).toBe("")
  })

  it("パスワードの誤りはこれまでどおりエラーで出す", async () => {
    mocks.login.mockRejectedValueOnce(new ApiClientError(401, "メールアドレスまたはパスワードが正しくありません"))
    render(<LoginForm />)
    submitPassword()
    expect((await screen.findByRole("alert")).textContent).toBe("メールアドレスまたはパスワードが正しくありません")
    expect(screen.queryByLabelText("確認コード")).toBeNull()
  })
})
