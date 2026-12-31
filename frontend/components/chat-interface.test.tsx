import { describe, it, expect, vi, beforeEach, afterEach } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"

import { ChatInterface, toConversation } from "./chat-interface"
import { ApiClientError } from "@/lib/api"

// AI チャット（D-13 — POST /api/v1/chat。定型のサンプルの答えはデモモードだけ）

const chat = vi.fn()
let hotelId = "h1"
const usage = vi.hoisted(() => vi.fn())
vi.mock("@/components/auth-provider", () => ({ useAuth: () => ({ hotelId }) }))
vi.mock("@/lib/api/usage", () => ({ trackUsage: usage }))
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
    hotelId = "h1"
    usage.mockReset()
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
  })
  afterEach(() => vi.unstubAllGlobals())

  it("入力欄の下に、個人情報を入れないよう注意書きを出す（AI リスクシート No.2）", () => {
    render(<ChatInterface isOpen onClose={vi.fn()} />)
    expect(screen.getByTestId("chat-privacy-note").textContent).toContain("個人情報は入力しないでください")
  })

  it("挨拶を除いた会話を送り、AI の答えを出す", async () => {
    chat.mockResolvedValueOnce({ reply: "今月の着地見込みは予算比 95.0% です。" }).mockResolvedValueOnce({ reply: "12/5（金）です。" })
    render(<ChatInterface isOpen onClose={vi.fn()} />)
    expect(screen.queryByText(/サンプル/)).toBeNull()
    ask("今月は予算に届きそう？")
    expect(await screen.findByText("今月の着地見込みは予算比 95.0% です。")).toBeTruthy()
    expect(chat).toHaveBeenCalledWith("h1", [{ role: "user", content: "今月は予算に届きそう？" }], undefined)
    expect(usage).toHaveBeenCalledWith("chat_sent", "h1")
    expect(usage).toHaveBeenCalledWith("chat_completed", "h1")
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
    expect(usage.mock.calls.map((call) => call[0])).toEqual([
      "chat_sent",
      "chat_failed",
      "chat_retried",
      "chat_completed",
    ])
  })

  it("開いている画面と月を一緒に送り、答えの箇条書き・太字を描く（HTML は文字のまま）", async () => {
    chat.mockResolvedValueOnce({ reply: "残室は次のとおりです。\n・12/20（日）残り**18室**\n・12/26（土）残り3室\n<img src=x onerror=alert(1)>" })
    render(<ChatInterface isOpen onClose={vi.fn()} context={{ tab: "ダイナミックプライシング", year: 2027, month: 1 }} />)
    ask("残室は？")
    const item = await screen.findByText(/12\/20/)
    expect(item.tagName).toBe("LI")
    expect(screen.getByText("18室").tagName).toBe("STRONG")
    expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy()
    expect(document.querySelector("img")).toBeNull()
    expect(chat.mock.calls[0][2]).toEqual({ tab: "ダイナミックプライシング", year: 2027, month: 1 })
  })

  it.each(["Claude API のキーが未設定です", "登録データから照会できます"])("定型照会に切り替えられる %s", async (message) => {
    chat.mockRejectedValueOnce(new ApiClientError(503, message)).mockResolvedValueOnce({ reply: "データベース照会" })
    render(<ChatInterface isOpen onClose={vi.fn()} />)
    ask("予算は？")
    fireEvent.click(await screen.findByText("明日の残室と推奨ランクを照会"))
    expect(await screen.findByText("データベース照会")).toBeTruthy()
    expect(chat.mock.calls[1][1].at(-1).content).toBe("明日の残室と推奨ランク")
  })

  it("よくある質問は押すとすぐ送る", async () => {
    chat.mockResolvedValueOnce({ reply: "届きそうです。" })
    render(<ChatInterface isOpen onClose={vi.fn()} />)
    fireEvent.click(screen.getByText("今月は予算に届きそう？"))
    expect(await screen.findByText("届きそうです。")).toBeTruthy()
    expect(chat.mock.calls[0][1]).toEqual([{ role: "user", content: "今月は予算に届きそう？" }])
  })

  it("新しい会話で会話を消し、ホテルを切り替えても消す", async () => {
    chat.mockResolvedValue({ reply: "答え" })
    const { rerender } = render(<ChatInterface isOpen onClose={vi.fn()} />)
    ask("質問1")
    expect(await screen.findByText("答え")).toBeTruthy()
    fireEvent.click(screen.getByLabelText("新しい会話を始める"))
    expect(screen.queryByText("質問1")).toBeNull()
    ask("質問2")
    expect(await screen.findByText("答え")).toBeTruthy()
    hotelId = "h2"
    rerender(<ChatInterface isOpen onClose={vi.fn()} />)
    expect(screen.queryByText("質問2")).toBeNull()
  })

  it("送る会話は直近20件までで、AI の答えから始めない", () => {
    const history = Array.from({ length: 23 }, (_, i) => ({
      id: String(i),
      role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
      content: `m${i}`,
      timestamp: new Date(),
    }))
    const conversation = toConversation(history)
    expect(conversation[0]).toEqual({ role: "user", content: "m4" })
    expect(conversation).toHaveLength(19)
    expect(conversation[conversation.length - 1].content).toBe("m22")
  })
})
