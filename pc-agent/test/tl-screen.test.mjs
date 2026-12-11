import test from 'node:test'
import assert from 'node:assert/strict'
import { inspectScreen } from '../src/tl-screen.mjs'
import { loadDataset } from '../src/run.mjs'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const now = new Date('2026-12-11T02:00:00Z')
const plans = ['朝食付', '素泊まり']
const date = '2026-12-16'
const ds = {kind:'site-controller-rates', file:'tl-rates.csv', rateGroupCode:'BASE', roomTypeCode:'TWN', columns:{date:'宿泊日',rankCode:'料金ランク'}}
const config = {expectedHotelId:'test', datasets:[ds], tlScreen:{facilityId:'001',facilityName:'テスト',netGroup:'ガーデン',plans}}
const request = {hotelId:'test',netGroup:'ガーデン',rateGroupCode:'BASE',roomTypeCode:'TWN',plans,from:date,to:date,mode:'read'}
const screen = {origin:'https://tl-lincoln.net', facilityId:'001',facilityName:'テスト',netGroup:'ガーデン',observedAt:now.toISOString(),
  view:'プラン・料金一覧',days:[{date,rows:plans.map(plan=>({plan,rank:'AS'}))}]}
const change = {...request,mode:'prepare',before:'AS',after:'A'}
const edit = {changes:[{date,rank:'A'}],leftPlans:plans,otherChanges:false,button:'送信して処理を続ける'}
const popup = {...screen,view:'ランク一括',edit}
test('all plans agree and agent reads the resulting CSV', async () => {
  const dir = await mkdtemp(join(tmpdir(),'tl-read-'))
  try {
    const path = join(dir,ds.file)
    await writeFile(path,inspectScreen(config,screen,request,now))
    assert.deepEqual((await loadDataset(ds,[path])).rows,[{date,rankCode:'AS'}])
  } finally { await rm(dir,{recursive:true}) }
})
test('wrong origin, hotel, scope, stale or incomplete readings are rejected',()=>{
  for(const delta of [{origin:'https://tl-lincoln.net.invalid'},{facilityId:'1'},{facilityName:'別館'},{netGroup:'別室'},
    {observedAt:'2026-12-11T01:50:00Z'},{days:[]},{days:[...screen.days,...screen.days]},
    {days:[{date,rows:[{plan:plans[0],rank:'A'},{plan:plans[1],rank:'AS'}]}]}])
    assert.throws(()=>inspectScreen(config,{...screen,...delta},request,now))
  for(const delta of [{hotelId:'other'},{rateGroupCode:'OTHER'},{roomTypeCode:''},{plans:['朝食付']},{to:'2026-12-17'}])
    assert.throws(()=>inspectScreen(config,screen,{...request,...delta},now))
})
test('preview only, reject extra dates, plan mismatch, stale rank and other operations',()=>{
  assert.match(inspectScreen(config,popup,change,now),/未送信/)
  for(const delta of [{changes:[...edit.changes,...edit.changes]},{changes:[{date:'2026-12-10',rank:'A'}]},
    {changes:[{date,rank:'B'}]},{leftPlans:[plans[0],plans[0]]},{leftPlans:[...plans,'別プラン']},{otherChanges:true},{button:'送信して閉じる'}])
    assert.throws(()=>inspectScreen(config,{...popup,edit:{...edit,...delta}},change,now))
  assert.throws(()=>inspectScreen(config,popup,{...change,before:'C'},now))
  assert.throws(()=>inspectScreen(config,{...popup,observedAt:'2026-12-17T00:00:00Z'},change,new Date('2026-12-17T00:00:00Z')))
})
test('verify requires a new observation after submission and every target changed',()=>{
  const verify = {...change,mode:'verify',preparedAt:'2026-12-11T01:58:00Z',sentAt:'2026-12-11T01:59:00Z'}
  const after = {...screen,days:[{date,rows:plans.map(plan=>({plan,rank:'A'}))}]}
  assert.match(inspectScreen(config,after,verify,now),/全対象が一致/)
  assert.throws(()=>inspectScreen(config,screen,verify,now))
  assert.throws(()=>inspectScreen(config,{...after,observedAt:verify.sentAt},verify,now))
})

test('www付きの正式なHTTPS originを許可し、別ホスト・HTTP・ポート・パスを拒否', () => {
  const read = (/** @type {string} */ origin) => inspectScreen(config, {...screen,origin}, request, now)
  assert.equal(read('https://www.tl-lincoln.net'), read('https://tl-lincoln.net'))
  for (const origin of ['http://www.tl-lincoln.net','https://www.tl-lincoln.net.invalid','https://www.tl-lincoln.net:8080','https://www.tl-lincoln.net/path']) assert.throws(()=>read(origin))
})
