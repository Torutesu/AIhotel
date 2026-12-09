import { test, expect } from '@playwright/test'
import { ACCOUNTS, login, DEMO_PASSWORD } from './helpers'

test('クライアント指摘: 実APIの予約比較・年度・ランク承認を共通画面で操作できる', async ({ page }) => {
  test.setTimeout(120000)
  await login(page, ACCOUNTS.admin)
  await expect(page.getByLabel('対応が必要なアラート', {exact:true})).toHaveCSS('max-height','320px')
  await expect(page.getByRole('region', {name:'AI解説の本文'})).toHaveCSS('max-height','160px')
  const comparison = page.waitForResponse(r => r.url().includes('/dashboard/bookings/comparison') && r.status() === 200)
  await page.getByLabel('比較日（365日前まで）').fill(new Date(Date.now()-60*86400000).toISOString().slice(0,10))
  expect((await (await comparison).json()).data.source).toBe('ledger')
  await page.getByRole('combobox',{name:'KPI集計期間'}).click()
  await page.getByRole('option',{name:'年度累計',exact:true}).click()
  await expect(page.getByRole('columnheader',{name:'年度累計実績',exact:true})).toBeVisible()
  await page.getByRole('button',{name:'ダイナミックプライシング',exact:true}).click()
  await page.getByRole('tab',{name:'ランク変更案',exact:true}).click()
  await expect(page.getByRole('region',{name:'TOTAL比較',exact:true})).toBeVisible()
  await page.getByRole('combobox',{name:'TOTAL比較の対象'}).selectOption({index:1})
  await expect(page.getByRole('columnheader',{name:'日のタイプ',exact:true})).toBeVisible()
  await page.getByRole('combobox',{name:'TOTAL比較の対象'}).selectOption('month')
  await page.getByRole('region',{name:'TOTAL比較',exact:true}).screenshot({path:'test-results/client-total-real-api.png'})
  const field = page.locator('select[aria-label$="の変更ランク"]').first()
  await expect(field).toBeEnabled()
  const options = await field.locator('option').evaluateAll(elements => elements.map(el => (el as HTMLOptionElement).value).filter(Boolean))
  const next = options.find(value => value !== '')!
  await field.selectOption(next)
  // Repeat runs choose a different value if the first rank is already approved.
  if (await page.getByRole('button',{name:'一括承認（0件）',exact:true}).count()) await field.selectOption(options.find(value => value !== next)!)
  await page.getByRole('button',{name:'一括承認（1件）',exact:true}).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('ログインパスワード').fill(DEMO_PASSWORD)
  const response = page.waitForResponse(r => r.url().includes('/pricing/rank-approvals') && r.request().method() === 'POST')
  await dialog.getByRole('button',{name:'1件を承認して保存'}).click()
  expect((await response).status()).toBe(200)
  await expect(dialog).toBeHidden()
  await expect(page.getByRole('button',{name:'一括承認（0件）',exact:true})).toBeDisabled()
})

test('共通帳票のCSVを実APIからダウンロードできる',async({page})=>{
 await login(page,ACCOUNTS.manager)
 await page.goto('/?tab=reports')
 await page.locator('#report-format').click()
 await page.getByRole('option',{name:'CSV',exact:true}).click()
 const downloaded=page.waitForEvent('download')
 await page.getByRole('button',{name:'レポートをダウンロード',exact:true}).click()
 const file=await downloaded
 expect(file.suggestedFilename()).toMatch(/\.csv$/)
 expect(await file.failure()).toBeNull()
})
