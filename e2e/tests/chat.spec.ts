import { test, expect } from "@playwright/test"
import { ACCOUNTS, login } from "./helpers"

test("キー未設定時に自由質問から実データ照会へ切り替えられる", async ({ page, baseURL }) => {
  test.skip(process.env.CHAT_DB_E2E !== "1" || !baseURL || !["localhost", "127.0.0.1"].includes(new URL(baseURL).hostname), "隔離したキー未設定の API 専用")
  await login(page, ACCOUNTS.manager)
  await page.getByRole("button", { name: "AIアシスタントを開く", exact: true }).click()
  await page.getByRole("button", { name: "今月は予算に届きそう？" }).click()
  await expect(page.getByRole("alert").filter({ hasText: "キーが未設定" })).toBeVisible()
  await page.getByRole("button", { name: "明日の残室と推奨ランクを照会" }).click()
  await expect(page.getByText(/データベース照会・日本時間/)).toBeVisible()
  await expect(page.getByText(/キーが未設定/)).toHaveCount(0)
})
