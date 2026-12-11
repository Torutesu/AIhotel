import { test, expect } from '@playwright/test'
import { readFile } from 'node:fs/promises'
import { splitCsvRecords, splitCsvLine, unescapeCsvCell } from '../../frontend/lib/csv'

test('外部要因の画面とダウンロードCSVが一致し、日本語・根拠URL・指標を保持する', async ({ page }) => {
  await page.goto('/')
  await page.getByLabel('メールアドレス',{exact:true}).fill('owner@example.test')
  await page.getByLabel('パスワード',{exact:true}).fill('local-e2e-owner-pass')
  await page.getByRole('button',{name:'ログイン',exact:true}).click()
  await expect(page.getByRole('button',{name:'ログアウト',exact:true})).toBeVisible()
  const issuedResponse=await page.request.post('/api/demo/trials',{data:{name:'外部需要確認ホテル',kind:'PROSPECT_HOTEL',days:30}})
  expect(issuedResponse.status()).toBe(201)
  const issued=(await issuedResponse.json()).data
  await page.context().clearCookies()
  await page.goto('http://localhost:3100/'+new URL(issued.loginUrl).search)
  await page.getByLabel('パスワード',{exact:true}).fill(issued.password)
  await page.getByRole('button',{name:'ログイン',exact:true}).click()
  await expect(page.getByRole('heading',{name:'KPI進捗状況',exact:true})).toBeVisible()
  await page.getByRole('button',{name:'外部需要動向',exact:true}).click()
  for (const category of ['気候要因','インバウンド動向','アクセス']) {
    await page.getByRole('button',{name:`${category}の一覧を開く`,exact:true}).click()
    const dialog=page.getByRole('dialog')
    await expect(dialog.getByRole('heading',{name:`${category}の一覧`,exact:true})).toBeVisible()
    const visibleRows=await dialog.locator('tbody tr').evaluateAll(rows=>rows.map(row=>{
      const cells=Array.from(row.querySelectorAll('td'))
      return {name:cells[0].textContent!.trim(),note:cells[3].textContent!.trim(),url:cells[5].querySelector('a')?.getAttribute('href') ?? '',kpis:Array.from(cells[4].querySelectorAll('dd')).map(el=>el.textContent!.trim())}
    }))
    expect(visibleRows.length).toBeGreaterThan(0)
    const pending=page.waitForEvent('download')
    await dialog.getByRole('button',{name:'CSV出力',exact:true}).click()
    const download=await pending
    const stamp=new Date(Date.now()+9*3600000).toISOString().slice(0,10).replaceAll('-','')
    expect(download.suggestedFilename()).toBe(`外部需要動向_${category}_${stamp}_サンプル.csv`)
    const content=await readFile((await download.path())!,'utf8')
    expect(content.charCodeAt(0)).toBe(0xfeff)
    expect(content).toContain('\r\n')
    const rows=splitCsvRecords(content.slice(1)).filter(r=>r.raw).map(r=>splitCsvLine(r.raw).map(unescapeCsvCell))
    expect(rows[0]).toEqual(['出どころ','区分','項目','状況','傾向','内容','指標','値','補足','根拠のURL','データ区分'])
    expect(rows.slice(1).every(r=>r.length===11&&r[1]===category&&r[10]==='デモ・サンプル')).toBe(true)
    for (const visible of visibleRows) {
      const matching=rows.slice(1).filter(r=>r[2]===visible.name)
      expect(matching).toHaveLength(Math.max(1,visible.kpis.length))
      expect(matching.every(r=>r[5]===visible.note&&r[9]===visible.url)).toBe(true)
      if(visible.kpis.length)expect(matching.map(r=>r[7])).toEqual(visible.kpis)
    }
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
    await expect(page.getByRole('button',{name:`${category}の一覧を開く`,exact:true})).toBeFocused()
  }
  for (const category of ['イベント','新規ホテル']) {
    await page.getByRole('button',{name:`${category}の一覧を開く`,exact:true}).click()
    const dialog=page.getByRole('dialog')
    if(category==='イベント')await dialog.getByRole('button',{name:'すべて',exact:true}).click()
    await expect(dialog.locator('tbody tr').first()).toBeVisible()
    const visibleNames=await dialog.locator('tbody tr').evaluateAll(rows=>rows.map(r=>r.querySelectorAll('td')[1].textContent!.trim()))
    const pending=page.waitForEvent('download')
    await dialog.getByRole('button',{name:'CSV出力',exact:true}).click()
    const download=await pending
    const csv=await readFile((await download.path())!,'utf8')
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    const rows=splitCsvRecords(csv.slice(1)).filter(r=>r.raw).map(r=>splitCsvLine(r.raw))
    expect(rows).toHaveLength(visibleNames.length+1)
    expect(rows[0][0]).toBe(category==='イベント'?'イベント名':'ホテル名')
    rows.slice(1).forEach((row,index)=>{
      expect(row).toHaveLength(8)
      expect(visibleNames[index]).toContain(unescapeCsvCell(row[0]))
    })
    await page.keyboard.press('Escape')
    await expect(dialog).toBeHidden()
  }

})
