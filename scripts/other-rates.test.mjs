import { test } from 'node:test'
import assert from 'node:assert/strict'
import { breakfast, jtb } from './other-rates.mjs'

const date = '2026-12-20'
const target = {title:'ABCホテル',code:'1234567'}
test('JTB: dated two-adult total only, no meal or price ranges',()=>{
  const page = '<title>ＡＢＣホテル</title>/htl/1234567/?checkindate=20261220&roomassign=m2 value="2026/12/20 - 1泊"'
  const card = '<h2 class="f-list-card-name">宿泊</h2><span class="f-list-card-special__text">食事なし</span>'+
    '<p class="f-list-card-price-total-text">おとな2名1泊1部屋合計</p>税込35,000円<p class="f-list-card-price-person-text">17,500円</p>'
  const read = input => jtb(page+input,target,date)
  assert.equal(jtb(page+card,target,date,"朝食のみ"),null)
  assert.equal(jtb(page+card.replace("食事なし","朝食のみ"),target,date,"朝食のみ"),35000)
  const standard = name => jtb(page.replace('1234567','8728005')+card.replace('宿泊',name).replace('食事なし','朝食のみ'),
    {...target,code:'8728005'},date,'朝食のみ')
  for (const name of ['スタンダード（朝食付）','【カジュアルステイ】朝食付き'])assert.equal(standard(name),35000)
  for (const name of ['【早期14★カジュアルステイ】朝食付き','【40％OFF】早割60日前優待（朝食付）','スタンダード（朝食付）会員限定'])assert.equal(standard(name),null)
  assert.equal(read(card+card.replace('35,','30,')),30000)
  for (const bad of [card.replace('2名','1名'),card.replace('食事なし','朝食付'),card.replace('円','円〜')]) assert.equal(read(bad),null)
  assert.equal(jtb(page+card,target,'2026-12-21'),null)
  assert.equal(jtb(page+card,{...target,code:'7654321'},date),null)
})
test('official: only regular breakfast with tax and service for exact stay',()=>{
  const page = 'ABCホテル 2026/12/20 - 2026/12/21 一部屋あたりのご利用人数 大人2名様'+
    '<h2 data-testid="plan-card">【ベストレート】朝食付</h2>食事: 朝食 合計金額 大人 × 2名 1泊の料金 '+
    '会員価格 30,000 円 通常価格 40,000 円 1泊の料金 消費税・サービス料込'
  assert.equal(breakfast(page,target,date),40000)
  for(const bad of ['通常価格','朝食付','大人 × 2名','2026/12/21','サービス料込','ABCホテル']) {
    assert.equal(breakfast(page.replace(bad,''),target,date),null)
  }
})
test('official hotel logo must match even if another hotel is named in prose',()=>{
  const html = '2026/12/20 - 2026/12/21 一部屋あたりのご利用人数 大人2名様'+
    '<h2 data-testid="plan-card">【ベストレート】朝食付</h2>食事: 朝食 合計金額 大人 × 2名 1泊の料金 通常価格 40,000 円 1泊の料金 消費税・サービス料込'
  assert.equal(breakfast('<img alt="ABC ホテル">'+html,target,date),40000)
  assert.equal(breakfast('<img alt="他館">ABCホテル'+html,target,date),null)
})
