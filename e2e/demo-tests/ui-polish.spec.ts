import { expect, test } from "@playwright/test"
import { checkSharedUI } from "../ui/shared-quality"

for (const theme of ["light", "dark"] as const) {
  test(`デモの共通UI: ${theme}`, async ({ page }, testInfo) => {
    await page.addInitScript(value => localStorage.setItem("theme", value), theme)
    await page.goto("/")
    await page.getByLabel("メールアドレス", { exact: true }).fill("owner@example.test")
    await page.getByLabel("パスワード", { exact: true }).fill("local-e2e-owner-pass")
    await page.getByRole("button", { name: "ログイン", exact: true }).click()
    await expect(page.getByRole("heading", { name: "概要", exact: true })).toBeVisible()
    const response = await page.request.post("/api/demo/trials", {
      data: { name: `共通UI ${theme}`, kind: "PROSPECT_HOTEL", days: 30 },
    })
    expect(response.status()).toBe(201)
    const issued = (await response.json()).data
    const shareUrl = new URL(issued.shareUrl)
    await page.goto(`http://localhost:3100${shareUrl.pathname}${shareUrl.search}${shareUrl.hash}`)
    await expect(page.getByRole("main")).toHaveAttribute("aria-label", "ダッシュボード")
    await checkSharedUI(page, testInfo, theme)
  })
}
