import test from 'node:test'
import assert from 'node:assert/strict'
import { readOffers } from './jalan-room-only.mjs'
import { parseJalanPlans } from '../backend/dist/services/competitorRates/crawler/sites/jalan.js'

const head = '<title>見本ホテルの料金</title><option value="0" selected>食事なし</option>'
function plan(meal, price) {
  return `<div class="p-planCassette__header p-searchResultItem__header">
  <dd class="p-mealType__value">${meal}</dd>
  <tr class="js-searchYadoRoomPlanCd ">
  <a class="p-searchResultItem__planName jsc-planDetailLink" href="/plan?stayYear=2027&amp;stayMonth=01&amp;stayDay=07&amp;roomCount=1&amp;stayCount=1&amp;yadNo=123456&amp;adultNum=2">ツイン</a>
  <td class="p-searchResultItem__totalCell"><span class="p-searchResultItem__total line-through">9,000円</span>
  <span class="p-searchResultItem__total">${price}円</span></td></tr></tbody></div>`
}
const read = html => readOffers(html,123456,'見本ホテル','2027-01-07',2,parseJalanPlans)
test('同じ条件の食事なしの合計最安だけを採用', () => {
  assert.equal(read(head+plan('朝のみ','8,000')+plan('食事なし','24,000')+plan('食事なし','19,900')),19900)
})
test('条件不一致と空応答を保存しない', () => {
  const html = head+plan('食事なし','19,900')
  for (const key of ['roomCount','stayCount','adultNum','stayYear','stayDay','stayMonth','yadNo']) {
    assert.equal(read(html.replace(key+'=',key+'=9')),null)
  }
  assert.equal(read(head),null)
  assert.equal(read(head+plan('朝のみ','19,900')),null)
  assert.throws(()=>read(html.replace('見本ホテル','別ホテル')))
  assert.throws(()=>read(html.replace('selected','')))
})
test('朝のみは通常プラン・正しい施設・宿泊日・大人2名の合計に限定',()=>{
  const readBreakfast=html=>readOffers(html,123456,'見本ホテル','2027-01-07',2,parseJalanPlans,'朝のみ')
  const heading=head.replace('value="0"','value="1"').replace('食事なし','朝のみ')
  const card=plan('朝のみ','85,800').replace('<dd','<p class="p-searchResultItem__catchPhrase">スタンダード（朝食付）</p><dd')
  assert.equal(readBreakfast(heading+card.replace('スタンダード','早割').replace('85,800','51,480')+card),85800)
  for(const key of ['スタンダード','朝のみ','adultNum','yadNo','stayDay'])assert.equal(readBreakfast(heading+card.replace(key,'不一致')),null)
  assert.throws(()=>readBreakfast(head+card))
  assert.throws(()=>read(heading+card))
})
