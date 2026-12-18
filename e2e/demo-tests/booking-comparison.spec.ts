import { expect, test } from "@playwright/test"

test("booking comparison and fiscal start month", async ({ page, browser }) => {
  test.setTimeout(120000)

  await page.goto("/")
  await page.getByLabel("メールアドレス", { exact: true }).fill("owner@example.test")
  await page.getByLabel("パスワード", { exact: true }).fill("local-e2e-owner-pass")
  await page.getByRole("button", { name: "ログイン", exact: true }).click()
  await expect(page.getByRole("button", { name: "ダッシュボード", exact: true }).first()).toBeVisible()

  const response = await page.request.post("/api/demo/trials", {
    data: { name: "予約比較ホテル", kind: "PROSPECT_HOTEL", days: 30 },
  })
  expect(response.status()).toBe(201)
  const issued = (await response.json()).data
  const shareUrl = new URL(issued.shareUrl)

  const guest = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const visitor = await guest.newPage()
  await visitor.goto(`http://localhost:3100${shareUrl.pathname}${shareUrl.search}${shareUrl.hash}`)
  await expect(visitor.getByText("過去の予約日との比較", { exact: true })).toBeVisible()

  const comparison = visitor.getByRole("region", { name: "予約残高の比較表" })
  await expect(comparison).toBeVisible()
  await expect(comparison).toContainText("予約室料売上")
  await expect(comparison).toContainText("予約室数（延べ）")
  await expect(visitor.getByText(/デモの予約明細サンプルです/)).toBeVisible()
  await comparison.screenshot({ path: "test-results/booking-comparison.png", animations: "disabled" })

  const dateInput = visitor.getByLabel("比較日（365日前まで）", { exact: true })
  await dateInput.fill("2099-01-01")
  await expect(visitor.getByRole("alert").filter({ hasText: "比較日は" })).toBeVisible()

  await visitor.getByRole("button", { name: "設定", exact: true }).click()
  const fiscalStart = visitor.getByLabel("年度の起算月", { exact: true })
  await expect(fiscalStart).toBeVisible()
  await fiscalStart.selectOption("1")
  await visitor.locator('button[form="hotel-settings-form"]').click()
  await expect(visitor.getByText("ホテル設定を保存しました", { exact: true })).toBeVisible()

  await visitor.getByRole("button", { name: "ダッシュボード", exact: true }).click()
  await visitor.getByRole("combobox", { name: "KPI集計期間", exact: true }).click()
  await visitor.getByRole("option", { name: "年度累計", exact: true }).click()
  await expect(visitor.getByText(/年度（1月〜/)).toBeVisible()

  await guest.close()
})
