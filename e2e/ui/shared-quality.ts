import { expect, type Page, type TestInfo } from "@playwright/test"

/** UI-Q2/Q3: 実API・デモの両方から同じ操作性の契約を検証する。 */
export async function checkSharedUI(page: Page, testInfo: TestInfo, theme: "light" | "dark") {
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.getByRole("main")).toBeVisible()
  await expect(page.locator("[data-brand=revest-20261125]:visible svg")).toHaveAttribute("viewBox", "0 0 40 44")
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

  // UI-Q3: 設定の移動で編集中の内容を消さず、保存操作も発生させない。
  const hotelName = page.getByLabel("ホテル名", { exact: true })
  const originalName = await hotelName.inputValue()
  await hotelName.fill(`${originalName} QA未保存`)
  const shortcuts = page.getByRole("navigation", { name: "設定内の移動" })
  await shortcuts.getByRole("button", { name: "表示", exact: true }).click()
  await expect(page.locator("#settings-appearance")).toBeFocused()
  await shortcuts.getByRole("button", { name: "施設", exact: true }).click()
  await expect(hotelName).toHaveValue(`${originalName} QA未保存`)
  await hotelName.fill(originalName)

  const chatTrigger = page.getByRole("button", { name: "AIアシスタントを開く", exact: true })
  await chatTrigger.click()
  const chat = page.getByRole("dialog", { name: "AIアシスタント", exact: true })
  await expect(chat).toBeVisible()
  const chatBounds = await chat.boundingBox()
  expect(chatBounds!.width).toBeLessThanOrEqual(390)
  expect(chatBounds!.y + chatBounds!.height).toBeLessThanOrEqual(844)
  await page.screenshot({ path: testInfo.outputPath(`chat-mobile-${theme}.png`) })
  // Androidのキーボードで縮んだ高さに相当する画面でも、質問候補を畳んで会話を残す。
  await page.setViewportSize({ width: 390, height: 360 })
  const chatScroll = chat.locator("[data-slot=scroll-area-viewport]")
  await expect.poll(async () => (await chatScroll.boundingBox())?.height ?? 0).toBeGreaterThan(96)
  await expect(chat.getByText("よくある質問:", { exact: true })).toBeHidden()
  await page.screenshot({ path: testInfo.outputPath(`chat-mobile-short-${theme}.png`) })
  await page.setViewportSize({ width: 390, height: 844 })
  for (let i = 0; i < 10; i++) {
    await page.keyboard.press("Tab")
    expect(await chat.evaluate(el => el.contains(document.activeElement))).toBe(true)
  }
  await page.keyboard.press("Escape")
  await expect(chat).toBeHidden()
  await expect(chatTrigger).toBeFocused()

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
  // 全主要画面を同じ実装で確認。表の内部スクロールは許可し、ページ全体の横漏れを禁止する。
  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 })
    for (const label of ["ダッシュボード", "ダイナミックプライシング", "分析", "レポート", "外部需要動向", "設定"]) {
      if (width === 390) {
        await menu.click()
        await drawer.getByRole("button", { name: label, exact: true }).click()
      } else {
        await page.getByRole("button", { name: label, exact: true }).click()
      }
      await expect(page.getByRole("main")).toHaveAttribute("aria-label", label)
      await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeVisible()
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
      await expect.poll(() => page.getByRole("main").evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      // 別タブのスクロール位置を引き継いで見出しを隠さない。
      if (label !== "ダッシュボード") {
        await expect.poll(() => page.getByRole("main").evaluate(el => el.scrollTop)).toBe(0)
      }
      await page.screenshot({ path: testInfo.outputPath(`screen-${label}-${width}-${theme}.png`) })
      if (label === "ダイナミックプライシング" && width === 390) {
        const calendar = page.getByRole("region", { name: "日別価格カレンダー（縦横スクロール）", exact: true }).first()
        await calendar.scrollIntoViewIfNeeded()
        await calendar.evaluate(el => { el.scrollTop = 240; el.scrollLeft = 480 })
        await expect.poll(() => calendar.evaluate(el => el.scrollLeft)).toBeGreaterThan(100)
        const offsets = await calendar.evaluate(el => {
          const bounds = el.getBoundingClientRect()
          return {
            header: el.querySelector("thead")!.getBoundingClientRect().top - bounds.top,
            date: el.querySelector("tbody td")!.getBoundingClientRect().left - bounds.left,
          }
        })
        expect(offsets.header).toBeGreaterThanOrEqual(0)
        expect(offsets.header).toBeLessThanOrEqual(2)
        expect(offsets.date).toBeGreaterThanOrEqual(0)
        expect(offsets.date).toBeLessThanOrEqual(2)
        await page.screenshot({ path: testInfo.outputPath(`calendar-scrolled-${theme}.png`) })
        await calendar.evaluate(el => { el.scrollTop = 0; el.scrollLeft = 0 })
        const firstDay = calendar.getByRole("button", { name: /日のAI分析を開く/ }).first()
        await firstDay.focus()
        await page.keyboard.press("Enter")
        const analysisDialog = page.getByRole("dialog")
        await expect(analysisDialog).toBeVisible()
        await page.keyboard.press("Escape")
        await expect(analysisDialog).toBeHidden()
      }
      await page.getByRole("main").evaluate(el => { el.scrollTop = 240 })
    }
  }
  await page.setViewportSize({ width: 1440, height: 900 })
  await chatTrigger.click()
  await page.getByRole("button", { name: "レポート", exact: true }).click()
  await expect(chat).toBeVisible()
  await expect(page.getByRole("main")).toHaveAttribute("aria-label", "レポート")
  await page.screenshot({ path: testInfo.outputPath(`chat-desktop-${theme}.png`) })
  await chat.getByRole("button", { name: "AIアシスタントを閉じる" }).click()
  await expect(chatTrigger).toBeFocused()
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
  await page.screenshot({ path: testInfo.outputPath(`workspace-mobile-${theme}.png`) })
}
