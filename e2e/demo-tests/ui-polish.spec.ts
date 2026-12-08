import { test } from "@playwright/test"
import { checkSharedUI } from "../ui/shared-quality"

for (const theme of ["light", "dark"] as const) {
  test(`デモの共通UI: ${theme}`, async ({ page }, testInfo) => {
    await page.addInitScript(value => localStorage.setItem("theme", value), theme)
    await page.goto("/")
    await page.getByLabel("メールアドレス", { exact: true }).fill("owner@example.test")
    await page.getByLabel("パスワード", { exact: true }).fill("local-e2e-owner-pass")
    await page.getByRole("button", { name: "ログイン", exact: true }).click()
    await checkSharedUI(page, testInfo, theme)
  })
}
