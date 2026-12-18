import { expect, test, webkit } from "@playwright/test"

test("room-type batch approval: confirmation, persistence, isolation, mobile dark", async ({ page, browser }) => {
  test.setTimeout(240000)

  await page.goto("/")
  await page.getByLabel("メールアドレス", { exact: true }).fill("owner@example.test")
  await page.getByLabel("パスワード", { exact: true }).fill("local-e2e-owner-pass")
  await page.getByRole("button", { name: "ログイン", exact: true }).click()
  await expect(page.getByRole("heading", { name: "概要", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "ログアウト", exact: true })).toBeVisible()

  const issue = async (name: string) => {
    const response = await page.request.post("/api/demo/trials", {
      data: { name, kind: "PROSPECT_HOTEL", days: 30 },
    })
    expect(response.status()).toBe(201)
    return (await response.json()).data
  }
  const a = await issue("承認テストホテル")
  const b = await issue("別顧客")
  const loginPath = (url: string) => `http://localhost:3100/${new URL(url).search}`

  const guest = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const visitor = await guest.newPage()
  await visitor.goto(loginPath(a.loginUrl))
  await visitor.getByLabel("パスワード", { exact: true }).fill(a.password)
  await visitor.getByRole("button", { name: "ログイン", exact: true }).click()
  await expect(visitor.getByRole("heading", { name: "KPI進捗状況" })).toBeVisible()

  await visitor.goto("http://localhost:3100/?tab=pricing")
  await visitor.getByRole("tab", { name: "ランク変更案", exact: true }).click()
  const jstNow = new Date(Date.now() + 9 * 60 * 60 * 1000)
  const currentMonth = jstNow.getUTCMonth() + 1
  await visitor.getByRole("combobox", { name: "対象月", exact: true }).click()
  if (currentMonth > 1) await expect(visitor.getByRole("option", { name: `${currentMonth - 1}月`, exact: true })).toHaveCount(0)
  await visitor.keyboard.press("Escape")

  const selects = visitor.locator('select[aria-label$="の変更ランク"]')
  await expect(selects.first()).toBeEnabled()
  await selects.nth(0).selectOption("1")
  await selects.nth(1).selectOption("2")

  await visitor.getByRole("button", { name: /の人数別料金$/ }).first().click()
  await expect(visitor.getByRole("dialog").getByRole("heading", { name: "人数別料金" })).toBeVisible()
  await expect(visitor.getByRole("dialog").getByText("4名", { exact: true })).toBeVisible()
  await visitor.keyboard.press("Escape")

  // 未承認案はタブ移動と表示月の切り替えで失われない。
  await visitor.getByRole("button", { name: "分析", exact: true }).click()
  await visitor.getByRole("button", { name: "ダイナミックプライシング", exact: true }).click()
  await visitor.getByRole("tab", { name: "ランク変更案", exact: true }).click()
  await expect(selects.nth(0)).toHaveValue("1")
  await expect(selects.nth(1)).toHaveValue("2")

  const otherMonth = currentMonth === 12 ? 1 : currentMonth + 1
  if (currentMonth === 12) {
    await visitor.getByRole("combobox", { name: "表示月", exact: true }).click()
    await visitor.getByRole("option", { name: `${jstNow.getUTCFullYear() + 1}年`, exact: true }).click()
  }
  await visitor.getByRole("combobox", { name: "対象月", exact: true }).click()
  await visitor.getByRole("option", { name: `${otherMonth}月`, exact: true }).click()
  await expect(visitor.getByRole("button", { name: "一括承認（0件）", exact: true })).toBeDisabled()
  await visitor.getByRole("combobox", { name: "対象月", exact: true }).click()
  await visitor.getByRole("option", { name: `${currentMonth}月`, exact: true }).click()
  if (currentMonth === 12) {
    await visitor.getByRole("combobox", { name: "表示月", exact: true }).click()
    await visitor.getByRole("option", { name: `${jstNow.getUTCFullYear()}年`, exact: true }).click()
  }
  await expect(selects.nth(0)).toHaveValue("1")
  await expect(selects.nth(1)).toHaveValue("2")

  await visitor.getByRole("button", { name: "この月の変更を取り消す", exact: true }).click()
  await visitor.getByRole("button", { name: "編集を続ける", exact: true }).click()
  await expect(visitor.getByRole("button", { name: "一括承認（2件）", exact: true })).toBeEnabled()
  await visitor.getByRole("button", { name: "この月の変更を取り消す", exact: true }).click()
  await visitor.getByRole("button", { name: "未承認案を取り消す", exact: true }).click()
  await expect(visitor.getByRole("button", { name: "一括承認（0件）", exact: true })).toBeDisabled()
  await selects.nth(0).selectOption("1")
  await selects.nth(1).selectOption("2")

  await visitor.getByLabel("変更する部屋タイプ").selectOption("mock-room-type-1")
  await expect(visitor.getByText("未承認 2件（表示外の変更を含む）")).toBeVisible()
  await visitor.getByRole("button", { name: "一括承認（2件）", exact: true }).click()
  const dialog = visitor.getByRole("dialog")
  await expect(dialog.getByRole("row")).toHaveCount(3)
  await dialog.getByLabel("ログインパスワード").fill("incorrect-password")
  await dialog.getByRole("button", { name: "2件を承認して保存" }).click()
  await expect(dialog.getByRole("alert")).toContainText("正しくありません")
  await dialog.getByLabel("ログインパスワード").fill(a.password)
  const savedResponse = visitor.waitForResponse((response) => response.url().includes("/api/demo/rank-approvals") && response.request().method() === "POST")
  await dialog.getByLabel("ログインパスワード").press("Enter")
  const saved = await (await savedResponse).json()
  expect(saved.success).toBe(true)
  expect(saved.data.entries).toHaveLength(2)
  expect(saved.data.previousDay.entries).toEqual([])
  await expect(dialog).toHaveCount(0)

  await visitor.reload()
  await visitor.getByRole("tab", { name: "ランク変更案", exact: true }).click()
  await expect(selects.nth(0)).toHaveValue("1")
  await expect(selects.nth(1)).toHaveValue("2")
  await expect(visitor.getByRole("button", { name: "一括承認（0件）", exact: true })).toBeDisabled()
  await expect(visitor.getByText("前日未設定 → 新規承認", { exact: true })).toHaveCount(2)

  await selects.nth(0).selectOption("keep")
  await visitor.getByRole("button", { name: "一括承認（1件）", exact: true }).click()
  await expect(visitor.getByRole("dialog")).toContainText("KEEP")
  await visitor.getByRole("dialog").getByLabel("ログインパスワード").fill(a.password)
  await visitor.getByRole("button", { name: "1件を承認して保存" }).click()
  await expect(visitor.getByRole("dialog")).toHaveCount(0)
  await expect(visitor.getByText("KEEP · 承認済み", { exact: true })).toBeVisible()

  const demandFilter = visitor.getByLabel("需要アラートで絞り込み")
  await demandFilter.selectOption("A")
  await expect(visitor.getByRole("region", { name: "部屋タイプ別ランク変更の表" })).toBeVisible()
  await demandFilter.selectOption("all")
  await expect(visitor.getByLabel("日のタイプで絞り込み")).toBeVisible()
  await visitor.getByRole("region", { name: "部屋タイプ別ランク変更の表" }).scrollIntoViewIfNeeded()
  await visitor.screenshot({ path: "test-results/rank-approved-desktop.png", animations: "disabled" })

  const safari = await webkit.launch()
  try {
    const mobile = await safari.newContext({
      storageState: await guest.storageState(),
      viewport: { width: 375, height: 812 },
      isMobile: true,
      hasTouch: true,
    })
    await mobile.addInitScript(() => localStorage.setItem("theme", "dark"))
    const phone = await mobile.newPage()
    phone.on("dialog", (dialog) => void dialog.accept())
    await phone.goto("http://localhost:3100/?tab=pricing")
    await phone.getByRole("tab", { name: "ランク変更案", exact: true }).click()
    await phone.getByLabel("変更する部屋タイプ").selectOption("mock-room-type-2")
    await expect(phone.locator('select[aria-label$="の変更ランク"]').first()).toHaveValue("2")
    await phone.setViewportSize({ width: 320, height: 812 })
    const bounds = await phone.locator('select[aria-label$="の変更ランク"]').first().boundingBox()
    expect(bounds!.x).toBeGreaterThanOrEqual(0)
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(320)
    await phone.setViewportSize({ width: 375, height: 812 })
    await phone.locator('select[aria-label$="の変更ランク"]').first().selectOption("3")
    await phone.getByRole("button", { name: "一括承認（1件）", exact: true }).click()
    await expect(phone.getByRole("dialog")).toHaveCSS("opacity", "1")
    expect(await phone.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375)
    expect(await phone.getByRole("dialog").evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    await phone.screenshot({ path: "test-results/rank-confirm-mobile-dark.png", animations: "disabled" })
    await phone.getByRole("dialog").getByLabel("ログインパスワード").fill(a.password)
    await phone.getByRole("button", { name: "1件を承認して保存" }).click()
    await expect(phone.getByRole("dialog")).toHaveCount(0)
    await mobile.close()
  } finally {
    await safari.close()
  }

  // 同じデモホテルIDでも、別トライアルの承認済みランクは引き継がない。
  await visitor.goto(loginPath(b.loginUrl))
  await visitor.getByLabel("パスワード", { exact: true }).fill(b.password)
  await visitor.getByRole("button", { name: "ログイン", exact: true }).click()
  await expect(visitor.getByRole("heading", { name: "KPI進捗状況" })).toBeVisible()
  const { year, month } = saved.data
  const isolated = await visitor.request.get(`/api/demo/rank-approvals?hotelId=demo-hotel-001&year=${year}&month=${month}`)
  expect((await isolated.json()).data.entries).toHaveLength(0)
  await guest.close()
})
