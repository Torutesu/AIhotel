import test from 'node:test'
import assert from 'node:assert/strict'
import {rakutenRoom,rakutenUrl,officialRoom} from './public-room.mjs'
import {schedule,sources,links} from './rate-range.mjs'
const target={id:'example',title:'テスト',rakuten:'12345',code:'0000001',number:11,official:'12345678-1111-1111-1111-123456789abc'}
const day='2026-12-31'
test('朝食参考と素泊まりは別経路、公式だけで終了しない',()=>{
  const [normal,ref]=schedule([target])
  assert.deepEqual(sources(normal),['official','rakuten','jalan','jtb'])
  assert.deepEqual(sources(ref),['official'])
  assert.equal(ref.reference,'official')
  assert.deepEqual(sources(schedule([{...target,official:null,jtbBreakfast:true}],true)[0]),['jtb'])
  assert.throws(()=>links({...target,rakuten:'12/..'}))
})
test('楽天の検索条件、宿、食事、税込の合計、非会員を照合',()=>{
  const u=new URL(rakutenUrl(target.rakuten,day))
  assert.equal(u.searchParams.get('f_nen2'),'2027')
  const params={...Object.fromEntries(u.searchParams),f_no:12345,f_s1:0,f_s2:0,f_y1:0,f_y2:0,f_y3:0,f_y4:0}
  const form=Object.entries(params).map(([k,v])=>'<input value="'+v+'" name="'+k+'">').join('')
  const page='<title>テスト＜島＞</title><form id="dh-form-squeezes">'+form+'</form><h4>スタンダード</h4><dd class="htlPlnTypTxt"><span data-locate="roomType-option-meal">食事 朝食なし 夕食なし</span><span data-locate="plan-price-detail">大人2人 ／1泊の料金 (税込)</span><span class="ndPrice">合計<strong>25,000</strong>円</span><input id="totalPrice-12345-1-x" value="25000"/>'
  assert.equal(rakutenRoom(page,target,day),25000)
  const ana={...target,code:'8724004',rakuten:'1973'}
  const branded=page.replaceAll('12345','1973').replace('テスト','テスト ｂｙ ＩＨＧ')
  assert.equal(rakutenRoom(branded,ana,day),25000)
  assert.equal(rakutenRoom(branded,{...ana,code:'0000001'},day),null)
  assert.equal(rakutenRoom(branded.replace('スタンダード','限定プラン（朝食付）'),ana,day),null)
  const ref=page.replace('スタンダード','スタンダード（朝食付）').replace('朝食なし','朝食あり')
  const read=s=>rakutenRoom(s,target,day,'breakfast')
  assert.equal(read(ref),25000)
  assert.equal(rakutenRoom(ref,target,day),null)
  assert.equal(read(page),null)
  for(const bad of ['スタンダード','夕食なし','大人2人','25000','f_no','f_nen2','税込'])assert.equal(read(ref.replace(bad,'早割')),null)
  assert.deepEqual(sources({reference:'jtb',code:'8728005',rakuten:'178403',jtbBreakfast:true}),['jtb','rakuten'])
  for(const bad of ['スタンダード','朝食なし','夕食なし','大人2人','25000','f_no','f_nen2','税込','f_y3','テスト','25,000'])assert.equal(rakutenRoom(page.replace(bad,'会員限定'),target,day),null)
  assert.equal(rakutenRoom(page,target,'2026-12-30'),null)
})
test('公式の通常価格のみ、会員、朝食、別日、別施設は対象外',()=>{
  const page='<img alt="テスト">2026/12/31-2027/01/01 一部屋あたりのご利用人数大人2名<h2 data-testid="plan-card">素泊まり</h2>食事:なし 合計金額大人×2名1泊の料金 通常価格30,000円1泊の料金消費税・サービス料込'
  assert.equal(officialRoom(page,target,day),30000)
  for(const bad of ['食事:なし','テスト','2027','素泊まり','大人×2名','通常価格'])assert.equal(officialRoom(page.replace(bad,'朝食付'),target,day),null)
})
test('公式の参考料金を取れない時だけJTB朝食を照合。通常枠には流さない',()=>{
  const t={...target,jtbFallback:true}
  const refs=schedule([t],true)
  assert.equal(refs.length,1)
  assert.deepEqual(sources(refs[0]),['official','jtb'])
  assert.equal(sources(t).includes('rakuten'),true)
})
