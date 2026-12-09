import { test, expect } from '@playwright/test'

test('確認済みは残り、解決済みは消え、最後のタイプを解決しても全館へ戻れる', async ({page}) => {
  await page.goto('/')
  await page.getByLabel('メールアドレス',{exact:true}).fill('owner@example.test')
  await page.getByLabel('パスワード',{exact:true}).fill('local-e2e-owner-pass')
  await page.getByRole('button',{name:'ログイン',exact:true}).click()
  const list=page.getByRole('list',{name:'対応が必要なアラート',exact:true})
  await expect(list.locator(':scope > li')).toHaveCount(6)
  const filter=page.getByLabel('アラートの部屋タイプ',{exact:true})
  await filter.selectOption({label:'スタンダードシングル'})
  await expect(list.locator(':scope > li')).toHaveCount(1)
  await list.getByRole('button',{name:'確認済みにする',exact:true}).click()
  await expect(list.getByText('確認済み',{exact:true})).toBeVisible()
  await expect(list.locator(':scope > li')).toHaveCount(1)
  await list.getByRole('button',{name:'解決済みにする',exact:true}).click()
  await expect(filter).toHaveValue('all')
  await expect(list.locator(':scope > li')).toHaveCount(5)
  await filter.selectOption({label:'スタンダードダブル'})
  await list.getByRole('button',{name:'解決済みにする',exact:true}).click()
  await expect(filter).toBeHidden()
  await expect(list.locator(':scope > li')).toHaveCount(4)
  for(let remaining=4;remaining>0;remaining--) {
    await list.getByRole('button',{name:'解決済みにする',exact:true}).first().click()
    if(remaining>1) await expect(list.locator(':scope > li')).toHaveCount(remaining-1)
  }
  await expect(page.getByText('現在、対応が必要なアラート（Level 5・4）はありません。',{exact:true})).toBeVisible()
})
