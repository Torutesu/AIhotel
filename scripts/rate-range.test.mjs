import test from 'node:test'
import assert from 'node:assert/strict'
import {offsets,links,busy,serial,congestion} from './rate-range.mjs'
test('days 1 to 90 including the last day and seven-day refresh',()=>{
  assert.deepEqual(offsets(true),Array.from({length:90},(_,i)=>i+1))
  assert.deepEqual(offsets(false),[1,2,3,4,5,6,7])
})
test('distinguish busy page and refuse arbitrary target paths',()=>{
  assert.equal(busy('<title>ただいまアクセスしにくい状況が発生しております</title>'),true)
  assert.equal(busy('<title>テストホテル</title>'),false)
  assert.throws(()=>links({id:'a',title:'a',number:1000,code:'1234567/../'}))
})
test('same-host requests stay serialized after a failure',async()=>{
  const queue=serial(), history=[]
  await Promise.allSettled([queue(async()=>{history.push(1);await Promise.resolve();history.push(2);throw Error()}),queue(()=>history.push(3))])
  assert.deepEqual(history,[1,2,3])
})
test('repeated congestion pauses only the affected origin and successful responses reset counts',()=>{
  const stop=congestion()
  assert.equal(stop('jalan',true),false)
  assert.equal(stop('jalan',true),false)
  assert.equal(stop('jalan',false),false)
  assert.equal(stop('jalan',true),false)
  assert.equal(stop('jalan',true),false)
  assert.equal(stop('jtb',true),false)
  assert.equal(stop('jalan',true),true)
})
test('OTA missing results cannot erase fresh official rates or full dates',async()=>{
  const {keepDirect}=await import('./rate-range.mjs')
  const now=new Date()
  for(const source of ['official-full-breakfast','official-breakfast']){
    const row={source,price2P:source==='official-breakfast'?10000:null,observedAt:now}
    assert.equal(keepDirect(row,now),true)
    assert.equal(keepDirect(row,new Date(+now+48*3600000+1)),false)
  }
  assert.equal(keepDirect({source:'official-breakfast',price2P:null,observedAt:now},now),false)
})
test('90-day review distinguishes closures, time-limited sell-outs, prices and unresolved dates',async()=>{
  const {coverage}=await import('./rate-range.mjs')
  const now=new Date('2027-01-01T00:00Z')
  const days=offsets(true).map(n=>new Date(+now+n*86400000).toISOString().slice(0,10))
  const rows=days.map((day,i)=>({stayDate:new Date(day),observedAt:now,
    source:i<14?'official-closed-breakfast':i<17?'official-full-breakfast':'jtb-breakfast',price2P:i<17?null:35000}))
  const at=new Date(+now+48*3600000)
  assert.deepEqual(coverage(days,rows,at),{prices:73,closed:14,full:3,missing:[]})
  assert.deepEqual(coverage(days,rows,new Date(+at+1)).missing,days.slice(14))
  const reopened={...rows[14],observedAt:at,source:'rakuten-breakfast',price2P:42000}
  const missing={...rows[18],observedAt:at,price2P:null}
  assert.deepEqual(coverage(days,[reopened,...rows,missing],at),{prices:73,closed:14,full:2,missing:[days[18]]})
  assert.deepEqual(coverage(days,[],now).missing,days)
})
test('a higher OTA rate cannot displace a cheaper unexpired direct offer',async()=>{
  const {preferDirect}=await import('./rate-range.mjs')
  const observedAt=new Date(),row={source:'official-breakfast',observedAt,price2P:66000}
  assert.equal(preferDirect(row,85800,observedAt),true)
  assert.equal(preferDirect(row,60000,observedAt),false)
  assert.equal(preferDirect(row,85800,new Date(+observedAt+48*3600000+1)),false)
  assert.equal(preferDirect(undefined,85800,observedAt),false)
})
test('only the configured Risonare breakfast chain uses Jalan as a third provider',async()=>{
  const {coverage,sources}=await import('./rate-range.mjs')
  const t={number:331004,code:'8728005',rakuten:'178403',jtbBreakfast:true,reference:'jtb'}
  assert.deepEqual(sources(t),['jtb','rakuten','jalan'])
  assert.deepEqual(sources({...t,number:555555}),['jtb','rakuten'])
  const now=new Date(),day='2027-01-07'
  assert.equal(coverage([day],[{stayDate:new Date(day),observedAt:now,source:'jalan-breakfast',price2P:50000}],now).prices,1)
})
test('retry uncovered dates only, bounded during the 7-day refresh',async()=>{
  const {refreshDays,sources}=await import('./rate-range.mjs')
  const dates=offsets(true).map(String)
  assert.deepEqual(refreshDays(dates,['1','90','90','91']),[1,2,3,4,5,6,7,90])
  assert.deepEqual(refreshDays(dates,dates),dates.slice(0,13).map(Number))
  assert.deepEqual(refreshDays(dates,['1','90'],true),[1,90])
  assert.deepEqual(refreshDays(dates,[],true),[])
  assert.deepEqual(sources({first:'jtb',rakuten:'1973'}),['jtb','rakuten','jalan'])
})
test('explicit JTB zero meal count can skip pagination but does not mean sold out',async()=>{
  const {jtbNoRoom}=await import('./rate-range.mjs')
  const s='/htl/1234567/ value="2027/01/01 - 1泊" roomassign=m2 checkindate=20270101 食事なし<span class="f-list-narrowdown-field__num">0</span>'
  const check=html=>jtbNoRoom(html,{code:'1234567'},'2027-01-01')
  assert.equal(check(s),true)
  for(const token of ['1234567','m2','20270101','>0<'])assert.equal(check(s.replace(token,'x')),false)
  assert.equal(check(s+'f-list-card-special__text">食事なし</span>'),false)
})
test('separate breakfast coverage from room-only gaps and closures',async()=>{
  const {coverageNotice}=await import('./rate-range.mjs')
  const s=coverageNotice('テスト',{prices:68,closed:14,full:0,missing:offsets(true).slice(0,8)})
  assert.match(s,/素泊まりの比較料金は未確認/)
  assert.match(s,/90日中68日、公式休館14日、公式満室0日/)
  assert.match(s,/朝食付き未確認8日/)
  assert.doesNotMatch(coverageNotice('テスト',{prices:90,closed:0,full:0,missing:[]}),/朝食付き未確認/)
})

test('daily and missing-only runs reconcile the entire period, partial diagnostics do not',async()=>{
  const {useCoverageSummary}=await import('./rate-range.mjs')
  for(const args of [[],['--full'],['--gaps-only']])assert.equal(useCoverageSummary(args),true)
  for(const flag of ['--repair','--rooms-only','--reference-only'])assert.equal(useCoverageSummary([flag]),false)
})

test('provider counters remain separate from fallback coverage and real errors',async()=>{
  const {sourceResult}=await import('./rate-range.mjs')
  const summary='素泊まり・シーウッド：10日中7日保存。未確認3日'
  const r={attempts:3,count:0,issues:new Set(),deferred:0}
  const result=sourceResult(r,summary)
  assert.equal(result.status,'unconfirmed')
  assert.match(result.errorMessage,/3日確認、0日保存。全サイト合計/)
  assert.equal(sourceResult({...r,attempts:0,deferred:3},summary).status,'skipped')
  assert.equal(sourceResult({...r,count:2},summary).status,'partial')
  assert.equal(sourceResult({...r,count:3},summary).status,'succeeded')
  assert.equal(sourceResult({...r,issues:new Set(['混雑'])},summary).status,'failed')
  assert.equal(sourceResult({...r,count:1},summary,true).status,'failed')
  const blocked=sourceResult({...r,blocked:true,count:1},summary)
  assert.equal(blocked.status,'failed')
  assert.match(blocked.errorMessage,/^BLOCKED: /)
})

test('an OTA miss cannot invalidate a separately verified official room rate', async()=>{
  const {invalidatableSources}=await import('./rate-range.mjs')
  assert.deepEqual(invalidatableSources(['jtb','jalan','rakuten']),['jalan','jtb','jalan+jtb','rakuten'])
  assert.ok(invalidatableSources(['official','jtb']).includes('official'))
})

test('rotate far gaps and expiring offers within six extra slots; gaps-only stays exact',async()=>{
  const {refreshDays}=await import('./rate-range.mjs')
  const calendar=offsets(true).map(String)
  const missing=calendar.slice(7,15)
  const due=['1','8','16','17','90','91']
  const runs=[0,1,2].map(pass=>refreshDays(calendar,missing,false,due,pass))
  for(const r of runs){
    assert.deepEqual(r.slice(0,7),offsets(false))
    assert.equal(r.length,13)
    assert.equal(new Set(r).size,13)
  }
  assert.deepEqual([...new Set(runs.flat())],[...offsets(true).slice(0,17),90])
  assert.deepEqual(refreshDays(calendar,missing,true,due,1),missing.map(Number))
})
test('refresh only valid direct offers or explicit full notices in the last 12 hours',async()=>{
  const {expiringDirect}=await import('./rate-range.mjs')
  const now=new Date('2027-01-02T09:00:00Z')
  const row={date:new Date('2027-01-29'),dataSource:'official',price2P:28000,observedAt:new Date(+now-36*3600000)}
  const ref={stayDate:row.date,source:'official-full-breakfast',observedAt:new Date(+now-48*3600000)}
  for(const r of [row,ref,{...ref,source:'official-breakfast',price2P:50000}])
    assert.deepEqual(expiringDirect([r],now),['2027-01-29'])
  for(const r of [{...ref,source:'official-closed-breakfast'},{...row,dataSource:'manual'},
    {...row,reliability:'low'},{...row,observedAt:now},{...ref,observedAt:new Date(+ref.observedAt-1)}])
    assert.deepEqual(expiringDirect([r],now),[])
})
