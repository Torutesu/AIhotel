import { test, expect } from '@playwright/test'
import { ACCOUNTS, login } from './helpers'

for (const theme of ['light', 'dark']) {
  test(`共通レイアウト: ${theme}・スクロールとリサイズでページ外へはみ出さない`, async ({ page, baseURL }) => {
    test.skip(process.env.LAYOUT_E2E_LOCAL !== '1', 'Dedicated local real API required')
    if (!baseURL || !['localhost', '127.0.0.1'].includes(new URL(baseURL).hostname)) throw new Error('Local-only test')
    test.setTimeout(180000)
    await page.addInitScript(value => localStorage.setItem('theme', value), theme)
    await page.setViewportSize({ width: 1604, height: 1038 })
    await login(page, ACCOUNTS.admin)
    for (const size of [{width:1604,height:1038},{width:1604,height:1500},{width:1024,height:600},{width:390,height:844}]) {
      await page.setViewportSize(size)
      for (const name of ['外部需要動向', '設定', 'ダッシュボード']) {
        if (size.width < 768) await page.getByRole('button', {name:'メニューを開く',exact:true}).click()
        await page.getByRole('button', {name,exact:true}).click()
        const main = page.getByRole('main', {name,exact:true})
        await expect(main).toBeVisible()
        if (name === '外部需要動向') {
          const hotelName = main.getByText('ステーションホテル新館', {exact:true})
          await expect(hotelName).toBeVisible()
          await expect.poll(() => hotelName.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true)
        }
        await expect(main.getByText('読み込み中…', {exact:true})).toHaveCount(0)
        await page.waitForLoadState('networkidle')
        await expect.poll(() => main.evaluate(el => el.scrollTop)).toBe(0)
        await main.evaluate(el => { el.scrollTop = el.scrollHeight })
        await expect.poll(() => page.evaluate(() => ({
          y:window.scrollY,
          overflowY:Math.max(0,document.documentElement.scrollHeight-innerHeight),
          overflowX:Math.max(0,document.documentElement.scrollWidth-innerWidth),
        }))).toEqual({y:0,overflowY:0,overflowX:0})
        if (size.width >= 768) {
          const sidebar = page.locator('aside')
          await expect(sidebar).toBeVisible()
          const bounds = await sidebar.boundingBox()
          expect(bounds!.y).toBe(0)
          expect(bounds!.height).toBe(size.height)
          await expect(sidebar.getByRole('button',{name:'設定',exact:true})).toBeInViewport()
          await expect(sidebar.getByRole('button',{name:'ログアウト',exact:true})).toBeInViewport()
        }
        await expect(main).toBeInViewport()
        if (name === '外部需要動向') await page.screenshot({path:`test-results/external-${test.info().project.name}-${theme}-${size.width}x${size.height}.png`})
      }
      await page.screenshot({path:`test-results/layout-${test.info().project.name}-${theme}-${size.width}x${size.height}.png`})
    }
  })
}
