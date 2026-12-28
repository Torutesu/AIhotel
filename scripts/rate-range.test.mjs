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
