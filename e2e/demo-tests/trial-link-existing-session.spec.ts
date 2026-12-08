import { expect, test } from "@playwright/test"

test("以前の運営ログインが端末に残っていても共有リンクでデモへ切り替わる", async ({ page }) => {
  await page.goto("/")
  await page.getByLabel("メールアドレス", { exact: true }).fill("owner@example.test")
  await page.getByLabel("パスワード", { exact: true }).fill("local-e2e-owner-pass")
  await page.getByRole("button", { name: "ログイン", exact: true }).click()
  await expect(page.getByRole("button", { name: "ダッシュボード", exact: true }).first()).toBeVisible()
  const response = await page.request.post("/api/demo/trials", { data: { name: "保存済みログインとの切替", kind: "PROSPECT_HOTEL", days: 30 } })
  const issued = (await response.json()).data
  const url = new URL(issued.shareUrl)
  await page.goto(`http://localhost:3100${url.pathname}`)
  await expect(page.getByRole("button", { name: "ダッシュボード", exact: true }).first()).toBeVisible()
  const user = await page.evaluate(() => JSON.parse(localStorage.getItem("hrms.mockUser") || "null"))
  expect(user.role).toBe("ADMIN")
  expect(user.trial).toBeTruthy()
  expect(user.email).toBe(issued.trial.loginEmail)
})
