import test from 'node:test'
import assert from 'node:assert/strict'
import {check} from './inbox.mjs'
const now=new Date('2027-01-01T00:30:00Z')
const task={date:'2027-01-19',basis:'room',code:'8723019',sources:['jtb']}
const req={day:'2027-01-01',request:'20270101',issuedAt:'2026-12-31T23:05:00Z',tasks:[task]}
const row={code:task.code,date:task.date,source:'jtb',price2P:20000,adults:2,rooms:1,nights:1,taxIncluded:true,basis:'room',observedAt:'2027-01-01T00:00:00Z',plan:'スタンダード 素泊まり'}
const result={request:req.request,rows:[row],missing:[]}
test('accept exact gap or explicit missing; never fabricate prices',()=>{
  assert.deepEqual(check(req,result,now),[row])
  assert.deepEqual(check(req,{...result,rows:[],missing:['8723019/2027-01-19']},now),[])
})
test('strict contract and timing',()=>{
  for(const delta of [{plan:'早割 素泊まり'},{plan:'朝食付き'},{source:'official'},{hotelId:'wrong'},{price2P:0},{price2P:0.1},{code:'8724004'},{date:'2027-01-20'},{nights:2},{taxIncluded:false},{adults:1},{observedAt:'2027-01-01T00:31:00Z'},{observedAt:'2026-12-31T23:00:00Z'}])
    assert.throws(()=>check(req,{...result,rows:[{...row,...delta}]},now))
  assert.throws(()=>check(req,{...result,rows:[row,row]},now))
  assert.throws(()=>check(req,{...result,request:'old'},now))
  assert.throws(()=>check(req,{...result,rows:[]},now))
})
test('breakfast cannot cross into room only',()=>{
  const b={...task,basis:'breakfast',code:'8728005'}
  const data={...row,code:b.code,basis:b.basis,plan:'スタンダード 朝食付'}
  assert.deepEqual(check({...req,tasks:[b]},{...result,rows:[data]},now),[data])
  assert.throws(()=>check(req,{...result,rows:[data]},now))
})
