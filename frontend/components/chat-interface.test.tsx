import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { ChatInterface } from "./chat-interface"
import { ApiClientError } from "@/lib/api"

// AI チャット（D-13 — POST /api/v1/chat。定型のサンプルの答えはデモモードだけ）

const chat = vi.fn()
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ hotelId: "h1" }) }))
vi.mock("@/lib/api", async (orig) => ({
  ...(await orig<typeof import("@/lib/api")>()),
  api: { chat: (...a: unknown[]) => chat(...a) },
}))

function ask(text: string) {
  fireEvent.change(screen.getByPlaceholderText("質問を入力してください..."), { target: { value: text } })
  fireEvent.click(screen.getByLabelText("メッセージを送信"))
}

describe("ChatInterface", () => {
  beforeEach(() => {
    chat.mockReset()
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
  })
  afterEach(() => vi.unstubAllGlobals())

  it("挨拶を除いた会話を送り、AI の答えを出す", async () => {
    chat.mockResolvedValueOnce({ reply: "今月の着地見込みは予算比 95.0% です。" }).mockResolvedValueOnce({ reply: "12/5（金）です。" })
    render(<ChatInterface isOpen onClose={vi.fn()} />)
    expect(screen.queryByText(/サンプル/)).toBeNull()
    ask("今月は予算に届きそう？")
    expect(await screen.findByText("今月の着地見込みは予算比 95.0% です。")).toBeTruthy()
    expect(chat).toHaveBeenCalledWith("h1", [{ role: "user", content: "今月は予算に届きそう？" }])
    ask("上げる日は？")
    expect(await screen.findByText("12/5（金）です。")).toBeTruthy()
    expect(chat.mock.calls[1][1]).toEqual([
      { role: "user", content: "今月は予算に届きそう？" },
      { role: "assistant", content: "今月の着地見込みは予算比 95.0% です。" },
      { role: "user", content: "上げる日は？" },
    ])
  })

  it("日本語変換の確定Enterでは送信せず、通常のEnterで送信する", async () => {
    chat.mockResolvedValue({ reply: "回答" })
    render(<ChatInterface isOpen onClose={vi.fn()} />)
    const input = screen.getByLabelText("AIアシスタントへの質問")
    fireEvent.change(input, { target: { value: "今月の予算" } })
    fireEvent.keyDown(input, { key: "Enter", isComposing: true })
    fireEvent.keyDown(input, { key: "Enter", keyCode: 229 })
    expect(chat).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: "Enter", keyCode: 13 })
    expect(await screen.findByText("回答")).toBeTruthy()
    expect(chat).toHaveBeenCalledTimes(1)
  })

  it("高さが縮んだときは最新回答を追い、過去を読んでいる位置は維持する", () => {
    let resize = () => {}
    vi.stubGlobal("ResizeObserver", class {
      constructor(callback: () => void) { resize = callback }
      observe() {}
      disconnect() {}
    })
    render(<ChatInterface isOpen onClose={vi.fn()} />)
    const viewport = document.querySelector<HTMLElement>("[data-slot=scroll-area-viewport]")!
    let height = 500
    let top = 500
    Object.defineProperties(viewport, {
      scrollHeight: { configurable: true, get: () => 1000 },
      clientHeight: { configurable: true, get: () => height },
      scrollTop: { configurable: true, get: () => top, set: (value) => { top = Math.min(value, 1000 - height) } },
    })
    resize()
    height = 250
    resize()
    expect(top).toBe(750)
    top = 100
    height = 200
    resize()
    expect(top).toBe(100)
  })

  it("失敗したらエラーを出し、もう一度送れる", async () => {
    chat.mockRejectedValueOnce(new ApiClientError(503, "AI チャットは使えません")).mockResolvedValueOnce({ reply: "お答えします。" })
    render(<ChatInterface isOpen onClose={vi.fn()} />)
    ask("予算は？")
    expect((await screen.findByRole("alert")).textContent).toContain("AI チャットは使えません")
    fireEvent.click(screen.getByText("もう一度送る"))
    expect(await screen.findByText("お答えします。")).toBeTruthy()
    expect(chat.mock.calls[1][1]).toEqual([{ role: "user", content: "予算は？" }])
  })
})
