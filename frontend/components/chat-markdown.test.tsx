import { describe, it, expect } from "vitest"
import { render } from "@testing-library/react"

import { ChatMarkdown, parseChatMarkdown } from "./chat-markdown"

describe("parseChatMarkdown（AI チャットの答えの簡単な Markdown）", () => {
  it("段落・箇条書き・番号付き・見出し・表に分ける", () => {
    const blocks = parseChatMarkdown(
      "## 結論\n今月は届きそうです。\n理由は2つです。\n\n- 予約が前年より多い\n* 団体が入った\n\n1. 12/20\n2) 12/21\n\n| 日付 | 残室 |\n|---|---:|\n| 12/20 | 18 |\n| 12/21 | 5 |"
    )
    expect(blocks.map((b) => b.type)).toEqual(["h", "p", "ul", "ol", "table"])
    expect(blocks[1]).toEqual({ type: "p", lines: ["今月は届きそうです。", "理由は2つです。"] })
    expect(blocks[4]).toEqual({ type: "table", header: ["日付", "残室"], rows: [["12/20", "18"], ["12/21", "5"]] })
  })

  it("「・」は空白なしでも箇条書き。「**太字**」で始まる行は箇条書きにしない", () => {
    expect(parseChatMarkdown("・12/20 残り18室\n・12/21 残り5室")).toEqual([{ type: "ul", items: ["12/20 残り18室", "12/21 残り5室"] }])
    expect(parseChatMarkdown("**結論**: 届きそうです").map((b) => b.type)).toEqual(["p"])
  })

  it("区切り行の無い | の行は表にしない。行頭の数字だけ（12/20 など）は番号付きにしない", () => {
    expect(parseChatMarkdown("| a | b |\n12/20 は高需要です").map((b) => b.type)).toEqual(["p"])
  })

  it("太字・コードを要素にし、HTML は文字のまま出す", () => {
    const { container } = render(<ChatMarkdown text={"推奨は **12ランク（¥24,000）** です `B` <script>alert(1)</script>"} />)
    expect(container.querySelector("strong")?.textContent).toBe("12ランク（¥24,000）")
    expect(container.querySelector("code")?.textContent).toBe("B")
    expect(container.querySelector("script")).toBeNull()
    expect(container.textContent).toContain("<script>alert(1)</script>")
  })
})
