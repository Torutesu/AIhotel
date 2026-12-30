import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectOta, applyApproved } from '../src/facility-ops.mjs'

test('manual and scheduled requests coalesce, isolate failures and strip unlisted fields',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'ota-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  /** @type {unknown[]} */
  const calls = []
  const api = {status:async()=>({hotelId:'h',hotelName:'h',serverTime:'',otaRefreshRequests:['A'],otaScheduledChannels:['A','B']}),
    post:async(_path='',/** @type {Record<string,any>} */ body={})=>{
      calls.push(body)
      return {total:body.rows.length,accounts:1,dryRun:body.dryRun}
    }}
  const row = {externalCode:'a',name:'sale',startDate:'2027-01-01',endDate:'2027-02-01',guest:'sensitive'}
  const source = {facilityId:'f',fetch:async()=>({facilityId:'f',complete:true,rows:[row]})}
  const sources = new Map([['A',source],['B',{...source,facilityId:'other'}]])
  await assert.rejects(collectOta(api,'other',sources,dir))
  const result = await collectOta(api,'h',sources,dir,false)
  assert.deepEqual([...result],[['A','OK'],['B','FAILED']])
  assert.equal(calls.length,4)
  await assert.rejects(collectOta({...api,post:async()=>({})},'h',sources,dir,false),/受領/)
  assert(!JSON.stringify(calls).includes('sensitive'))
  assert.deepEqual(calls[3],{hotelId:'h',rows:[],accounts:[{channel:'B',status:'FAILED'}],dryRun:false})
})
test('preview, changed approval, re-read, lost acknowledgement and restart',async t=>{
  const dir = await mkdtemp(join(tmpdir(),'rate-'))
  t.after(()=>rm(dir,{recursive:true,force:true}))
  const c = {hotelId:'h',facilityId:'f',room:'x',group:'g',date:'2099-01-01',rank:'B',before:'A',version:2,approvedAt:'2026-01-01'}
  let rank='A', writes=0
  const adapter = {latest:async()=>c,read:async()=>({...c,rank}),compareAndSet:async()=>{writes++;rank='B'}}
  assert.equal(await applyApproved(c,adapter,dir),'PREVIEW')
  assert.equal(await applyApproved({...c,version:1},adapter,dir,true),'BLOCKED')
  assert.equal(await applyApproved({...c,group:'other'},adapter,dir,true),'BLOCKED')
  assert.equal(await applyApproved(c,adapter,dir,true),'VERIFIED')
  assert.equal(await applyApproved(c,adapter,dir,true),'MATCH')
  assert.equal(writes,1)
  rank='A'
  adapter.compareAndSet=async()=>{writes++;throw Error()}
  assert.equal(await applyApproved(c,adapter,dir,true),'REVIEW')
  assert.equal(await applyApproved(c,adapter,dir,true),'REVIEW')
  assert.equal(writes,2)
})
