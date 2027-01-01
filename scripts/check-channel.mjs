// Read-only. Each batch is one facility and one master revision.
// Each parent is level 2. Its children are level 3 restatements or separate sales.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { strict as assert } from 'node:assert'

function pair(x) {
  assert(x && Number.isSafeInteger(x.rooms) && Number.isSafeInteger(x.revenue))
  return {rooms:x.rooms,revenue:x.revenue}
}
const add = (a,b,sign=1) => pair({rooms:a.rooms+sign*b.rooms,revenue:a.revenue+sign*b.revenue})
const sum = values => values.reduce((a,b)=>add(a,b),{rooms:0,revenue:0})
const key = value => {
  assert(typeof value === 'string' && value.length && value === value.trim())
  return value
}
export function reconcile(batch,hotelId,version) {
  assert.equal(key(batch.hotelId),key(hotelId))
  assert.equal(key(batch.version),key(version))
  const master = new Map()
  for (const r of batch.master) {
    assert(!master.has(key(r.parent)))
    const children = new Set(r.children.map(key))
    assert.equal(children.size,r.children.length)
    master.set(r.parent,children)
  }
  assert(master.size && batch.days.length)
  const seen = new Set()
  const days = batch.days.map(d=>{
    assert.equal(d.hotelId,hotelId)
    assert.equal(d.version,version)
    assert.equal(new Date(d.date).toISOString().slice(0,10),d.date)
    assert(!seen.has(d.date))
    seen.add(d.date)
    const pending = new Set(master.keys())
    const groups = d.groups.map(g=>{
      assert(pending.delete(g.parent))
      assert(['inclusive','exclusive'].includes(g.mode))
      const required = new Set(master.get(g.parent))
      const children = sum(g.children.map(c=>{
        assert(required.delete(c.code))
        return pair(c)
      }))
      assert.equal(required.size,0)
      const direct = g.mode==='inclusive' ? add(pair(g),children,-1) : pair(g)
      const total = add(direct,children)
      return {parent:g.parent,direct,children,total,review:[direct,children,total,...g.children].some(x=>x.rooms<0||x.revenue<0)}
    })
    assert.equal(pending.size,0)
    const total = sum(groups.map(g=>g.total))
    const delta = add(total,pair(d.total),-1)
    return {date:d.date,groups,total,delta,ok:!delta.rooms&&!delta.revenue&&!groups.some(g=>g.review)}
  })
  return {ok:days.every(d=>d.ok),days}
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  try {
    const result = reconcile(JSON.parse(readFileSync(0,'utf8')),process.argv[2],process.argv[3])
    console.log(JSON.stringify(result))
    if (!result.ok) process.exitCode=1
  } catch {
    console.error('検算中止。施設、版、対象日、経路の過不足・重複、集計方式、室数・室料を確認してください。')
    process.exitCode=2
  }
}
