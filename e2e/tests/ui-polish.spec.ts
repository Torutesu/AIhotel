import { test } from "@playwright/test"
import { ACCOUNTS, login } from "./helpers"
import { checkSharedUI } from "../ui/shared-quality"

for (const theme of ["light", "dark"] as const) {
  test(`実APIの共通UI: ${theme}`, async ({ page }, testInfo) => {
    await page.addInitScript(value => localStorage.setItem("theme", value), theme)
    await login(page, ACCOUNTS.admin)
    await checkSharedUI(page, testInfo, theme)
  })
}
