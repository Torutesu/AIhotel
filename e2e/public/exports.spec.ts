import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'

// 公開デモの閲覧と保存のみ。運営アカウント・登録データの変更操作を含めない。
for (const theme of ['light','dark']) {
  test(`公開デモ: 再読込・画像・CSV・${theme}`,async ({page}) => {
    test.skip(process.env.PUBLIC_EXPORT_QA !== '1','Explicit public QA invocation required')
    await page.addInitScript(value => localStorage.setItem('theme',value),theme)
    await page.goto('/')
    await expect(page.getByRole('main')).toBeVisible({timeout:30000})
    await page.reload()
    const card = page.getByTestId('monthly-booking-curve')
    await expect(card.getByRole('button',{name:'画像保存',exact:true})).toBeEnabled({timeout:30000})
    for (const width of [1440,390]) {
      await page.setViewportSize({width,height:900})
      for (const [button,ext] of [['画像保存','png'],['CSV出力','csv']]) {
        const pending = page.waitForEvent('download')
        await card.getByRole('button',{name:button,exact:true}).click()
        const download = await pending
        expect(download.suggestedFilename().normalize('NFC')).toContain('_サンプル.')
        const path = test.info().outputPath(`${theme}-${width}.${ext}`)
        await download.saveAs(path)
        const bytes = await readFile(path)
        if (ext === 'png') {
          expect(bytes.subarray(1,4).toString()).toBe('PNG')
          expect(bytes.readUInt32BE(16)).toBe(2256)
          expect(bytes.readUInt32BE(20)).toBeGreaterThan(680)
          expect(bytes.length).toBeGreaterThan(10000)
        } else {
          expect(bytes.subarray(0,3).toString('hex')).toBe('efbbbf')
          expect(bytes.toString()).toContain('デモ・サンプル')
          expect(bytes.toString()).toContain('ADR（円）')
        }
      }
    }
    await page.setViewportSize({width:1440,height:900})
    await page.getByRole('button',{name:'外部需要動向',exact:true}).click()
    for(const name of ['気候要因','インバウンド動向','アクセス','イベント','新規ホテル']) {
      await page.getByRole('button',{name:`${name}の一覧を開く`,exact:true}).click()
      const dialog = page.getByRole('dialog')
      await expect(dialog).toBeVisible()
      const pending = page.waitForEvent('download')
      await dialog.getByRole('button',{name:'CSV出力',exact:true}).click()
      const download = await pending
      const path = test.info().outputPath(`${name}.csv`)
      await download.saveAs(path)
      const bytes = await readFile(path)
      expect(bytes.subarray(0,3).toString('hex')).toBe('efbbbf')
      expect(bytes.toString().trim().split('\r\n').length).toBeGreaterThan(1)
      await page.keyboard.press('Escape')
    }
    await page.getByRole('button',{name:'レポート',exact:true}).click()
    await expect(page.getByRole('button',{name:'レポートをダウンロード'})).toBeDisabled()
  })
}
