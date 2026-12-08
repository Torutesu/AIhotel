import { expect, test } from "@playwright/test"

// 遅い回線でHTMLだけが表示されても、初期化前の入力を受け付けて消してしまわない。
test("招待の初期化が終わってから入力でき、入力したパスワードで設定を完了する", async ({ page, request }) => {
  const origin = "http://localhost:3100"
  const login = await request.post(`${origin}/api/demo/admin/session`, { data: { email: "owner@example.test", password: "local-e2e-owner-pass" } })
  expect((await login.json()).data.loggedIn).toBe(true)
  const invite = await request.post(`${origin}/api/demo/admin/operators`, {
    headers: { origin }, data: { email: "readiness@example.test", action: "invite" },
  })
  expect(invite.status()).toBe(200)
  const { data: { url } } = await invite.json()
  let release!: () => void
  const hydration = new Promise<void>(resolve => { release = resolve })
  await page.route(/\/_next\/static\/.*\.js/, async route => { await hydration; await route.continue() })
  try {
    await page.goto(url, { waitUntil: "commit" })
    const password = page.getByLabel("新しいパスワード", { exact: true })
    const confirmation = page.getByLabel("パスワード（確認）", { exact: true })
    await expect(password).toBeVisible()
    await expect(password).toBeDisabled({ timeout: 2_000 })
    await expect(confirmation).toBeDisabled()
    await expect(page.getByRole("button", { name: "設定して有効にする" })).toBeDisabled()
    release()
    await expect(password).toBeEnabled()
    await password.fill("ReadinessTest123!")
    await confirmation.fill("ReadinessTest123!")
    const [response] = await Promise.all([
      page.waitForResponse(res => res.url().endsWith("/api/demo/admin/activate") && res.request().method() === "POST", { timeout: 20_000 }),
      page.getByRole("button", { name: "設定して有効にする" }).click(),
    ])
    expect(response.status()).toBe(200)
    await expect(page.getByText(/設定が完了しました/)).toBeVisible()
  } finally { release() }
})
