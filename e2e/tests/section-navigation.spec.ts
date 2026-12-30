import { test, expect } from '@playwright/test'
import { ACCOUNTS, login, collectProblems } from './helpers'

for (const width of [1440, 768, 375]) {
  test('認証維持・分析全タブ・設定内移動・料金切替 ' + width, async ({page}) => {
    const problems = collectProblems(page)
    await login(page, ACCOUNTS.admin)
    await page.setViewportSize({width, height: 812})
    const layout = async () => {
      await expect(page.getByText('再試行',{exact:true})).toHaveCount(0)
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth)).toBeLessThanOrEqual(1)
    }
    await page.goto('/?tab=analysis')
    for (const name of ['実績推移','需要構成','予約動向','競合比較','OTA販促状況','フリー分析']) {
      const tab = page.getByRole('tab',{name,exact:true})
      await tab.click()
      await expect(tab).toHaveAttribute('aria-selected','true')
      await expect(page.getByRole('tabpanel',{name,exact:true})).toBeVisible()
      await layout()
    }
    await page.reload()
    await expect(page.getByRole('tab',{name:'フリー分析'})).toHaveAttribute('aria-selected','true')
    await page.goto('/?tab=settings')
    const nav = page.getByRole('navigation',{name:'設定内の移動'})
    for(const [id,name] of Object.entries({hotel:'施設',pricing:'料金・予算',competitors:'競合',accounts:'アカウント',appearance:'表示'})) {
      await nav.getByRole('button',{name,exact:true}).click()
      await expect(page.locator('#settings-'+id)).toBeFocused()
      await layout()
    }
    await page.goto('/?tab=pricing')
    for(const name of ['ランク変更案','ランク設定・日別状況']) {
      const tab=page.getByRole('tab',{name,exact:true})
      await tab.click()
      await expect(tab).toHaveAttribute('aria-selected','true')
      await layout()
    }
    expect(problems).toEqual([])
  })
}
