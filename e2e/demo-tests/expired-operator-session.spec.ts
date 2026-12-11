import { expect, test } from "@playwright/test"

test("運営セッションが失効したら保存済みユーザーを復元せずログインへ戻す", async ({ page }) => {
  await page.goto("/?tab=settings")
  await page.getByLabel("メールアドレス", { exact: true }).fill("owner@example.test")
  await page.getByLabel("パスワード", { exact: true }).fill("local-e2e-owner-pass")
  await page.getByRole("button", { name: "ログイン", exact: true }).click()
  await expect(page.getByRole("heading", { name: "概要", exact: true })).toBeVisible()
  await page.goto("/operations?section=trials")
  await expect(page.getByRole("button", { name: "トライアルを発行", exact: true })).toBeVisible()
  await page.context().clearCookies()
  await page.reload()
  await expect(page.getByRole("button", { name: "ログイン", exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "トライアルを発行", exact: true })).not.toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem("hrms.mockUser"))).toBeNull()
})
