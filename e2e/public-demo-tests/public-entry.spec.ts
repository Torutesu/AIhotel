import { expect, test } from "@playwright/test"
for (const path of ["/", "/?trial=demo-trial-12345678"]) {
  test(`Cookieがなく古いログイン情報があっても ${path} から公開デモに入る`, async ({ page, context }) => {
    await context.addInitScript(() => {
      localStorage.setItem("hrms.accessToken", "old-token")
      localStorage.setItem("hrms.mockUser", JSON.stringify({ id: "old", role: "PLATFORM_ADMIN", email: "old@example.test" }))
    })
    await page.goto(path)
    await expect(page.getByRole("heading", { name: "デモホテル東京", exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "ログイン", exact: true })).not.toBeVisible()
    expect((await page.request.get("/api/demo/trials")).status()).toBe(403)
    await page.getByRole("button", {name:"ダイナミックプライシング",exact:true}).click()
    await page.getByRole("tab", {name:"ランク変更案",exact:true}).click()
    await expect(page.locator('select[aria-label$="の変更ランク"]').first()).toBeEnabled()
    await expect(page.getByRole("button", {name:"ログイン",exact:true})).not.toBeVisible()
    await page.getByRole("button", {name:"ダッシュボード",exact:true}).click()
    await expect(page.getByRole("heading", {name:"デモホテル東京",exact:true})).toBeVisible()
    await context.clearCookies()
    await page.reload()
    await expect(page.getByRole("heading", { name: "デモホテル東京", exact: true })).toBeVisible()
  })
}
test("別のトライアルIDを共通デモとして自動認証しない", async ({ page }) => {
  await page.goto("/?trial=demo-trial-87654321")
  await expect(page.getByRole("button", { name: "ログイン", exact: true })).toBeVisible()
})
