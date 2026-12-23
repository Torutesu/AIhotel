import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { ACCOUNTS, login } from './helpers'

for (const theme of ['light', 'dark']) {
  test(`画像とCSVの実ファイル・${theme}`, async ({ page, baseURL }) => {
    if (!baseURL || !['localhost','127.0.0.1'].includes(new URL(baseURL).hostname)) throw new Error('Local-only test')
    test.setTimeout(180000)
    await page.addInitScript(value => localStorage.setItem('theme', value), theme)
    await login(page, ACCOUNTS.admin)
    const card = page.getByTestId('monthly-booking-curve')
    await expect(card.getByRole('button',{name:'画像保存',exact:true})).toBeEnabled()
    for (const width of [1440, 390]) {
      await page.setViewportSize({width,height:900})
      await card.scrollIntoViewIfNeeded()
      const pngPromise = page.waitForEvent('download')
      await card.getByRole('button',{name:'画像保存',exact:true}).click()
      const png = await pngPromise
      expect(png.suggestedFilename()).toMatch(/稼働ADR月間推移_\d{4}-\d{2}-\d{2}\.png$/)
      const path = test.info().outputPath(`${theme}-${width}.png`)
      await png.saveAs(path)
      const bytes = await readFile(path)
      expect(bytes.subarray(1,4).toString()).toBe('PNG')
      expect(bytes.readUInt32BE(16)).toBeGreaterThanOrEqual(1440)
      expect(bytes.readUInt32BE(20)).toBeGreaterThan(680)
      expect(bytes.length).toBeGreaterThan(10000)
      await expect(card.getByRole('button',{name:'画像保存',exact:true})).toBeEnabled()
      const csvPromise = page.waitForEvent('download')
      await card.getByRole('button',{name:'CSV出力',exact:true}).click()
      const csv = await csvPromise
      const csvPath = test.info().outputPath(`${theme}-${width}.csv`)
      await csv.saveAs(csvPath)
      const csvBytes = await readFile(csvPath)
      expect(csvBytes.subarray(0,3).toString('hex')).toBe('efbbbf')
      const records = csvBytes.toString('utf8').replace(/^\uFEFF/,'').trim().split('\r\n')
      expect(records[0]).toContain('予約室数（室）')
      expect(records[0]).toContain('ADR（円）')
      const stayDate = csv.suggestedFilename().match(/\d{4}-\d{2}-\d{2}/)![0]
      for (const record of records.slice(1)) {
        const cells = record.split(',')
        expect(cells[0]).toBe(stayDate)
        expect(cells[1]).toMatch(/^\d{4}-\d{2}-\d{2}$/)
        expect(cells.at(-1)).toBe('実データ')
      }
      await card.getByRole('combobox',{name:'宿泊日',exact:true}).click()
      await page.getByRole('option').filter({hasText:'/20'}).click()
      await expect(card.getByRole('button',{name:'CSV出力',exact:true})).toBeEnabled()
    }
  })
}

test('読み込み・通信失敗・データなしでは古い出力を保存できず、再試行で回復する', async ({page,baseURL}) => {
  if (!baseURL || !['localhost','127.0.0.1'].includes(new URL(baseURL).hostname)) throw new Error('Local-only test')
  await login(page, ACCOUNTS.admin)
  const card = page.getByTestId('monthly-booking-curve')
  await expect(card.getByRole('button',{name:'CSV出力'})).toBeEnabled()
  // 既定の宿泊日は今日の日付なので、同じ日を選ぶと再取得が起きない。今と違う日を選ぶ
  const selected = await card.getByRole('combobox',{name:'宿泊日',exact:true}).innerText()
  const failingDay = /\/22\D/.test(selected) ? '/21' : '/22'
  let release!: () => void
  const blocked = new Promise<void>(resolve => {release = resolve})
  await page.route('**/api/v1/daily/booking-curve?**', async route => {
    await blocked
    await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({success:false,error:'テスト用の通信失敗'})})
  })
  await card.getByRole('combobox',{name:'宿泊日',exact:true}).click()
  await page.getByRole('option').filter({hasText:failingDay}).click()
  await expect(card.getByRole('button',{name:'CSV出力'})).toBeDisabled()
  await expect(card.getByRole('button',{name:'画像保存'})).toBeDisabled()
  release()
  await expect(card.getByRole('button',{name:'再試行'})).toBeVisible()
  await expect(card.getByRole('button',{name:'CSV出力'})).toBeDisabled()
  await page.unroute('**/api/v1/daily/booking-curve?**')
  await page.route('**/api/v1/daily/booking-curve?**', async route => {
    const stayDate = new URL(route.request().url()).searchParams.get('date')
    await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({success:true,data:{hotelId:'empty',stayDate,totalRooms:100,points:[]}})})
  })
  await card.getByRole('button',{name:'再試行'}).click()
  await expect(card.getByText(/この宿泊日の予約の記録/)).toBeVisible()
  await expect(card.getByRole('button',{name:'CSV出力'})).toBeDisabled()
  await page.unroute('**/api/v1/daily/booking-curve?**')
  await card.getByRole('combobox',{name:'宿泊日',exact:true}).click()
  await page.getByRole('option').filter({hasText:'/23'}).click()
  await expect(card.getByRole('button',{name:'CSV出力'})).toBeEnabled()
})

test('月次レポートはCSV・PDF・Excelの実ファイルを保存できる', async ({page,baseURL}) => {
  if (!baseURL || !['localhost','127.0.0.1'].includes(new URL(baseURL).hostname)) throw new Error('Local-only test')
  await login(page, ACCOUNTS.manager)
  await page.getByRole('button',{name:'レポート',exact:true}).click()
  for (const [format,extension] of [['CSV','csv'],['PDF','pdf'],['Excel','xlsx']]) {
    await page.getByRole('combobox',{name:'出力形式',exact:true}).click()
    await page.getByRole('option',{name:format,exact:true}).click()
    const pending = page.waitForEvent('download')
    await page.getByRole('button',{name:'レポートをダウンロード'}).click()
    const download = await pending
    expect(download.suggestedFilename()).toMatch(new RegExp(`\\.${extension}$`))
    const path = test.info().outputPath(`report.${extension}`)
    await download.saveAs(path)
    const bytes = await readFile(path)
    expect(bytes.length).toBeGreaterThan(500)
    if (extension === 'pdf') expect(bytes.subarray(0,4).toString()).toBe('%PDF')
    if (extension === 'xlsx') expect(bytes.subarray(0,2).toString()).toBe('PK')
    if (extension === 'csv') {
      expect(bytes.subarray(0,3).toString('hex')).toBe('efbbbf')
      expect(bytes.toString()).toContain('室料')
    }
  }
})

test('外部需要動向の全5分類で一覧と同じCSVを保存できる', async ({page,baseURL}) => {
  if (!baseURL || !['localhost','127.0.0.1'].includes(new URL(baseURL).hostname)) throw new Error('Local-only test')
  await login(page, ACCOUNTS.admin)
  await page.getByRole('button',{name:'外部需要動向',exact:true}).click()
  for (const name of ['気候要因','インバウンド動向','アクセス','イベント','新規ホテル']) {
    await page.getByRole('button',{name:`${name}の一覧を開く`,exact:true}).click()
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    const output = dialog.getByRole('button',{name:'CSV出力',exact:true})
    if (await dialog.getByText('この区分の情報はまだありません。取得状況は「外部要因の取得状況」で確認できます。').isVisible()) {
      await expect(output).toBeDisabled()
      await page.keyboard.press('Escape')
      continue
    }
    await expect(output).toBeEnabled()
    const pending = page.waitForEvent('download')
    await output.click()
    const download = await pending
    const path = test.info().outputPath(`${name}.csv`)
    await download.saveAs(path)
    const bytes = await readFile(path)
    expect(bytes.subarray(0,3).toString('hex')).toBe('efbbbf')
    expect(bytes.toString()).not.toContain('[object Object]')
    expect(bytes.toString().trim().split('\r\n').length).toBeGreaterThan(1)
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  }
})
