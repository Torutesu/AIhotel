import { describe, it, expect } from "vitest"
import { inviteFormSchema } from "./user-invite-dialog"

// 招待フォームの初期パスワード（#89）: 空欄は招待（一時パスワードの発行）、入力するなら backend と同じ強度

const base = { email: "new@example.com", name: "新人", role: "OPERATOR" as const, hotelId: "h1" }

describe("inviteFormSchema", () => {
  it("初期パスワードは空欄でもよい（一時パスワードを発行する）", () => {
    expect(inviteFormSchema.safeParse({ ...base, password: "" }).success).toBe(true)
  })

  it("入力するなら英大文字・英小文字・数字・記号を含む10文字以上（#142、チェックシート 22-5）", () => {
    expect(inviteFormSchema.safeParse({ ...base, password: "Abcdefgh1!" }).success).toBe(true)
    // 9文字は通さない（以前の下限の8文字も）
    expect(inviteFormSchema.safeParse({ ...base, password: "Abcdefg1!" }).success).toBe(false)
    expect(inviteFormSchema.safeParse({ ...base, password: "Abcdef1!" }).success).toBe(false)
    expect(inviteFormSchema.safeParse({ ...base, password: "abcdefgh1!" }).success).toBe(false)
    // 記号が無いものは通さない
    expect(inviteFormSchema.safeParse({ ...base, password: "Abcdefghi1" }).success).toBe(false)
    expect(inviteFormSchema.safeParse({ ...base, password: "Abc1" }).success).toBe(false)
  })
})
