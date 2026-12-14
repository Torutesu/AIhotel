import { describe, expect, it } from "vitest"

import { isSampleAiSummary } from "./ai-summary"

describe("isSampleAiSummary", () => {
  it("seed/demo/mock の固定文だけをサンプルと判定する", () => {
    expect(isSampleAiSummary({ modelVersion: "seed-v1" })).toBe(true)
    expect(isSampleAiSummary({ modelVersion: "demo-v1" })).toBe(true)
    expect(isSampleAiSummary({ modelVersion: "mock-ai" })).toBe(true)
    expect(isSampleAiSummary({ modelVersion: "claude-sonnet-4-5" })).toBe(false)
    expect(isSampleAiSummary({ modelVersion: null })).toBe(false)
    expect(isSampleAiSummary({})).toBe(false)
  })
})
