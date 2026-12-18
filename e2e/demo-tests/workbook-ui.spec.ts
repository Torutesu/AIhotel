import { expect, test, webkit } from "@playwright/test"

test("workbook UI: KPI groups, rank review, report and WebKit mobile dark mode", async ({ page, browser }) => {
  test.setTimeout(240000)

  await page.goto("/")
  await page.getByLabel("メールアドレス", { exact: true }).fill("owner@example.test")
  await page.getByLabel("パスワード", { exact: true }).fill("local-e2e-owner-pass")
  await page.getByRole("button", { name: "ログイン", exact: true }).click()
  await expect(page.getByRole("button", { name: "ログアウト", exact: true })).toBeVisible()

  const response = await page.request.post("/api/demo/trials", {
    data: { name: "画面検証ホテル", kind: "PROSPECT_HOTEL" },
  })
  expect(response.status()).toBe(201)
  const issued = (await response.json()).data

  const guest = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const visitor = await guest.newPage()
  await visitor.goto(`http://localhost:3100/${new URL(issued.loginUrl).search}`)
  await visitor.getByLabel("パスワード", { exact: true }).fill(issued.password)
  await visitor.getByRole("button", { name: "ログイン", exact: true }).click()
  await expect(visitor.getByRole("heading", { name: "KPI進捗状況" })).toBeVisible()
  await expect(visitor.getByRole("columnheader", { name: "当月予約＋実績", exact: true })).toBeVisible()
  await expect(visitor.getByText(/月別実績・予約推移/)).toBeVisible()
  await expect(visitor.getByRole("list", { name: "対応が必要なアラート" })).toHaveCSS("max-height", "320px")
  await expect(visitor.getByRole("region", { name: "AI解説の本文" })).toHaveCSS("max-height", "160px")
  await expect(visitor.getByText("過去の予約日との比較", { exact: true })).toBeVisible()
  const comparisonDate = visitor.getByLabel("比較日（365日前まで）")
  const compareDate = new Date(Date.now() - 90 * 86400000).toISOString().slice(0, 10)
  await comparisonDate.fill(compareDate)
  await expect(visitor.getByRole("region", { name: "予約残高の比較表" }).getByRole("columnheader", { name: `${compareDate}時点` })).toBeVisible()
  await visitor.getByRole("combobox", { name: "KPI集計期間" }).click()
  await visitor.getByRole("option", { name: "年度累計", exact: true }).click()
  await expect(visitor.getByRole("columnheader", { name: "年度累計実績", exact: true })).toBeVisible()
  await visitor.getByRole("combobox", { name: "KPI集計期間" }).click()
  await visitor.getByRole("option", { name: /月集計/, exact: false }).click()
  for (const months of [6, 12]) {
    await visitor.locator("#kpi-month-span").click()
    await visitor.getByRole("option", { name: `${months}か月`, exact: true }).click()
    const trend = visitor.getByRole("region", { name: "月別推移の表" })
    await expect(trend.getByRole("columnheader")).toHaveCount(months + 1)
    await trend.evaluate((el) => { el.scrollLeft = 900 })
    expect(await trend.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
  }
  const kpiGrid = visitor.getByRole("region", { name: "KPI進捗の表" })
  await expect(kpiGrid).toBeVisible()
  await kpiGrid.evaluate((el) => { el.scrollLeft = 300 })
  await expect(kpiGrid.locator("thead tr").nth(0).locator("th").first()).toHaveCSS("position", "sticky")
  await expect(kpiGrid.locator("thead tr").nth(1).locator("th").first()).not.toHaveCSS("position", "sticky")
  const stickyCellAlpha = await kpiGrid.locator("tbody tr td").first().evaluate((el) => {
    const color = getComputedStyle(el).backgroundColor
    const modern = color.match(/\/\s*([\d.]+)\s*\)$/)
    if (modern) return Number(modern[1])
    const rgba = color.match(/^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/)
    return rgba ? Number(rgba[1]) : 1
  })
  expect(stickyCellAlpha).toBe(1)
  await visitor.getByRole("heading", { name: "KPI進捗状況" }).scrollIntoViewIfNeeded()
  await visitor.screenshot({ path: "test-results/workbook-dashboard.png", fullPage: true, animations: "disabled" })

  await visitor.goto("http://localhost:3100/?tab=pricing")
  await expect(visitor.getByRole("heading", { name: "ダイナミックプライシング", exact: true })).toBeVisible()
  await expect(visitor.getByRole("region", { name: "部屋タイプ別ランク変更の表" })).toBeHidden()
  const grid = visitor.getByRole("region", { name: "日別価格カレンダー（縦横スクロール）" })
  await expect(grid).toBeVisible()
  await visitor.getByLabel("需要水準", { exact: true }).click()
  await visitor.getByRole("option", { name: /^A/ }).click()
  await expect(visitor.getByRole("status").filter({ hasText: "月集計は全日" })).toBeVisible()
  await visitor.getByLabel("需要水準", { exact: true }).click()
  await visitor.getByRole("option", { name: "すべて", exact: true }).click()
  await grid.evaluate((el) => {
    el.scrollTop = 300
    el.scrollLeft = 350
  })
  expect(await grid.locator("thead").evaluate((el) => getComputedStyle(el).position)).toBe("sticky")
  await expect(grid.locator("tfoot td").first()).not.toHaveCSS("position", "sticky")
  await visitor.screenshot({ path: "test-results/workbook-pricing.png", fullPage: true, animations: "disabled" })

  await visitor.getByRole("tab", { name: "ランク変更案", exact: true }).click()
  await expect(grid).toBeHidden()
  await expect(visitor.getByRole("region", { name: "TOTAL比較", exact: true })).toBeVisible()
  await visitor.getByRole("combobox", { name: "TOTAL比較の対象" }).selectOption({ index: 1 })
  await expect(visitor.getByRole("columnheader", { name: "日のタイプ", exact: true })).toBeVisible()
  await visitor.getByRole("combobox", { name: "TOTAL比較の対象" }).selectOption("month")
  await visitor.getByRole("region", { name: "TOTAL比較", exact: true }).screenshot({ path: "test-results/client-total-comparison.png" })
  const select = visitor.locator('select[aria-label$="の変更ランク"]').first()
  await expect(select).toBeEnabled()
  await select.selectOption({ index: 1 })
  await expect(visitor.getByRole("button", { name: "一括承認（1件）", exact: true })).toBeVisible()

  const selectedRank = await select.inputValue()
  const selectedDateLabel = await select.getAttribute("aria-label")
  const initialParams = new URL(visitor.url()).searchParams
  const initialYear = Number(initialParams.get("year") ?? new Date().getFullYear())
  const initialMonth = Number(initialParams.get("month") ?? new Date().getMonth() + 1)
  const alternateMonth = initialMonth === 12 ? 1 : initialMonth + 1
  const alternateYear = initialMonth === 12 ? initialYear + 1 : initialYear
  const yearTrigger = visitor.getByRole("combobox", { name: "表示月", exact: true })
  const monthTrigger = visitor.getByRole("combobox", { name: "対象月", exact: true })
  if (alternateYear !== initialYear) {
    await yearTrigger.click()
    await visitor.getByRole("option", { name: `${alternateYear}年`, exact: true }).click()
  }
  await monthTrigger.click()
  await visitor.getByRole("option", { name: `${alternateMonth}月`, exact: true }).click()
  await expect(visitor).toHaveURL(new RegExp(`[?&]month=${alternateMonth}(&|$)`))
  await monthTrigger.click()
  await visitor.getByRole("option", { name: `${initialMonth}月`, exact: true }).click()
  if (alternateYear !== initialYear) {
    await yearTrigger.click()
    await visitor.getByRole("option", { name: `${initialYear}年`, exact: true }).click()
  }
  await expect(visitor).toHaveURL(new RegExp(`[?&]month=${initialMonth}(&|$)`))
  await expect(visitor.locator(`select[aria-label="${selectedDateLabel}"]`)).toHaveValue(selectedRank)
  const download = visitor.waitForEvent("download")
  await visitor.getByRole("button", { name: "変更案をCSVで控える" }).click()
  expect((await download).suggestedFilename()).toContain("部屋タイプ別ランク変更案")
  await visitor.getByRole("region", { name: "部屋タイプ別ランク変更の表" }).scrollIntoViewIfNeeded()
  await visitor.screenshot({ path: "test-results/workbook-rank-review.png", fullPage: true, animations: "disabled" })

  await visitor.goto("http://localhost:3100/?tab=reports")
  await expect(visitor.getByText("月次報告フォーム案", { exact: true })).toBeVisible()

  const state = await guest.storageState()
  const safari = await webkit.launch()
  try {
    for (const theme of ["light", "dark"] as const) {
      const context = await safari.newContext({
        storageState: state,
        viewport: { width: 375, height: 812 },
        isMobile: true,
        hasTouch: true,
      })
      await context.addInitScript((value) => localStorage.setItem("theme", value), theme)
      const phone = await context.newPage()
      phone.on("dialog", (dialog) => void dialog.accept())
      for (const tab of ["dashboard", "pricing", "reports"] as const) {
        await phone.goto(`http://localhost:3100/?tab=${tab}`)
        await expect(phone.locator("h1")).toBeVisible()
        if (tab === "dashboard") {
          await expect(phone.getByRole("heading", { name: "KPI進捗状況" })).toBeVisible()
        }
        if (tab === "pricing") {
          await phone.getByRole("tab", { name: "ランク変更案", exact: true }).click()
          await expect(phone.locator('select[aria-label$="の変更ランク"]').first()).toBeEnabled()
          await phone.locator('select[aria-label$="の変更ランク"]').first().selectOption({ index: 1 })
          await expect(phone.getByRole("button", { name: "一括承認（1件）", exact: true })).toBeVisible()
        }
        if (tab === "reports") {
          await expect(phone.getByText("月次報告フォーム案", { exact: true })).toBeVisible()
          await expect(phone.getByRole("button", { name: "レポートをダウンロード" })).toBeDisabled()
          await expect(phone.getByText(/デモでは画面プレビューをご覧/)).toBeVisible()
        }
        await phone.getByText(tab === "dashboard" ? "KPI進捗状況" : tab === "pricing" ? "部屋タイプ別ランク変更" : "月次報告フォーム案", { exact: true }).last().scrollIntoViewIfNeeded()
        expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
        await phone.screenshot({ path: `test-results/workbook-mobile-${theme}-${tab}.png`, fullPage: true, animations: "disabled" })
      }
      await phone.getByRole("button", { name: "AIアシスタントを開く", exact: true }).click()
      await phone.getByLabel("AIアシスタントへの質問", { exact: true }).fill("稼働率について教えてください")
      await phone.getByRole("button", { name: "メッセージを送信" }).click()
      await expect(phone.getByRole("log")).toContainText("デモ用の回答例です")
      await expect(phone.getByRole("dialog")).toHaveCSS("opacity", "1")
      expect(await phone.getByRole("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      await phone.screenshot({ path: `test-results/workbook-mobile-${theme}-chat.png`, animations: "disabled" })
      await phone.getByRole("button", { name: "AIアシスタントを閉じる", exact: true }).click()
      await expect(phone.getByRole("button", { name: "AIアシスタントを開く", exact: true })).toBeFocused()
      await context.close()
    }
  } finally {
    await safari.close()
    await guest.close()
  }
})
