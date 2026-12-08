import { expect, type Page, type TestInfo } from "@playwright/test"

/** UI-Q2: 実API・デモの両方から同じ操作性の契約を検証する。 */
export async function checkSharedUI(page: Page, testInfo: TestInfo, theme: "light" | "dark") {
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole("main")).toBeVisible()
  const menu = page.getByRole("button", { name: "メニューを開く", exact: true })
  await menu.click()
  const drawer = page.getByRole("dialog", { name: "メニュー", exact: true })
  await expect(drawer).toBeVisible()
  // 背景のチャットやフォームへTabが抜けない。
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press("Tab")
    expect(await drawer.evaluate(el => el.contains(document.activeElement))).toBe(true)
  }
  await page.keyboard.press("Escape")
  await expect(drawer).toBeHidden()
  await expect(menu).toBeFocused()
  await menu.click()
  await drawer.getByRole("button", { name: "設定", exact: true }).click()
  await expect(drawer).toBeHidden()
  await expect(page.getByRole("main")).toHaveAttribute("aria-label", "設定")
  await expect(menu).toBeFocused()
  await expect(page.getByLabel("ホテル名", { exact: true })).toBeVisible()
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
  await expect.poll(() => page.getByRole("main").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
  await page.screenshot({ path: testInfo.outputPath(`settings-mobile-${theme}.png`) })
  await menu.click()
  await drawer.getByRole("button", { name: "ログアウト", exact: true }).click()
  await page.getByRole("alertdialog").getByRole("button", { name: "キャンセル" }).click()
  await expect(drawer).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(menu).toBeFocused()

  // メニューを開いたままPC幅へ戻しても、操作不能な背景・トラップを残さない。
  await menu.click()
  await page.setViewportSize({ width: 1440, height: 900 })
  await expect(drawer).toBeHidden()
  await page.getByRole("button", { name: "サイドバーを折りたたむ" }).click()
  await page.getByRole("button", { name: "ダッシュボード", exact: true }).click()
  await expect(page.getByRole("main")).toHaveAttribute("aria-label", "ダッシュボード")
  await page.getByRole("button", { name: "サイドバーを開く" }).click()
  await expect(page.getByRole("heading", { name: "KPI進捗状況" })).toBeVisible()
  await page.screenshot({ path: testInfo.outputPath(`dashboard-desktop-${theme}.png`) })
  // 低い画面でも確認ダイアログをスクロールしてキャンセルできる。
  await page.setViewportSize({ width: 1024, height: 280 })
  await page.getByRole("button", { name: "ログアウト", exact: true }).click()
  const confirm = page.getByRole("alertdialog")
  await expect(confirm).toBeVisible()
  const bounds = await confirm.boundingBox()
  expect(bounds!.y).toBeGreaterThanOrEqual(0)
  expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(280)
  await confirm.getByRole("button", { name: "キャンセル" }).click()
  await expect(confirm).toBeHidden()
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: testInfo.outputPath(`dashboard-mobile-${theme}.png`) })
}
