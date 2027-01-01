import test from 'node:test'
import assert from 'node:assert/strict'
import { reconcile } from './check-channel.mjs'
const group = {parent:'001/01',mode:'inclusive',rooms:100,revenue:1200000,
  children:[{code:'01',rooms:50,revenue:500000},{code:'02',rooms:40,revenue:600000}]}
const day = {hotelId:'a',version:'1',date:'2027-01-01',total:{rooms:100,revenue:1200000},groups:[group]}
const run = (...days) => reconcile({hotelId:'a',version:'1',master:[{parent:'001/01',children:['01','02']}],days},'a','1')
test('内数と純額で室数と室料が一致し、再掲を二重計上しない',()=>{
  const result = run(day)
  assert.equal(result.ok,true)
  assert.deepEqual(result.days[0].groups[0].direct,{rooms:10,revenue:100000})
  assert.deepEqual(run({...day,groups:[{...group,mode:'exclusive',rooms:10,revenue:100000}]}),result)
  assert.equal(run({...day,groups:[{...group,mode:'exclusive'}]}).days[0].delta.rooms,90)
  assert.equal(run({...day,total:{rooms:100,revenue:1199999}}).ok,false)
})
test('別施設、旧版、不完全、曖昧、重複は集計しない',()=>{
  for(const bad of [{hotelId:'b'},{version:'0'},{groups:[]},{groups:[group,group]},
    ...[{mode:null},{children:[]},{children:[group.children[0],group.children[0]]},{rooms:null},{parent:'other'}].map(x=>({groups:[{...group,...x}]}))]){
    assert.throws(()=>run({...day,...bad}))
  }
  assert.throws(()=>run(day,day))
})
