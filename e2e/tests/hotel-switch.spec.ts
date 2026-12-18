import { expect, test } from "@playwright/test"

import { ACCOUNTS, DEMO_PASSWORD, login } from "./helpers"

// ホテル切替では、前ホテルで入力途中の画面状態を残さない（X-5）
test("ホテルを切り替えると保存していない設定入力を残さない", async ({ page }) => {
  await login(page, ACCOUNTS.admin)
  const adminToken = await page.evaluate(() => localStorage.getItem("hrms.accessToken"))
  expect(adminToken).toBeTruthy()

  const hotelName = `切替確認ホテル ${Date.now()}`
  const created = await page.request.post("/api/v1/hotels", {
    headers: { Authorization: `Bearer ${adminToken}` },
    data: { name: hotelName, totalRooms: 20 },
  })
  expect(created.ok()).toBeTruthy()
  const createdHotel = (await created.json()).data as { id: string }

  let platformToken: string | null = null
  try {
    await page.evaluate(() => {
      localStorage.removeItem("hrms.accessToken")
      localStorage.removeItem("hrms.refreshToken")
    })
    await login(page, "platform@example.com", DEMO_PASSWORD)
    platformToken = await page.evaluate(() => localStorage.getItem("hrms.accessToken"))

    await page.goto("/?tab=settings")
    const originalNameInput = page.getByLabel("ホテル名")
    await expect(originalNameInput).toHaveValue("デモホテル東京")
    await originalNameInput.fill("デモホテル東京（未保存の入力）")

    const switcher = page.getByRole("combobox", { name: "表示するホテルを切り替える" }).first()
    await switcher.click()
    await page.getByRole("option", { name: hotelName }).click()
    await expect(page.getByLabel("ホテル名")).toHaveValue(hotelName)

    await switcher.click()
    await page.getByRole("option", { name: "デモホテル東京" }).click()
    await expect(page.getByLabel("ホテル名")).toHaveValue("デモホテル東京")
  } finally {
    if (platformToken) {
      await page.request.delete(`/api/v1/hotels/${createdHotel.id}`, {
        headers: { Authorization: `Bearer ${platformToken}` },
      })
    }
  }
})
