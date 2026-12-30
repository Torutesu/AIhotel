import { it, expect } from 'vitest'
import { tuesdayDue, checkChange, scheduledOta } from './facilityOps.js'

const now = new Date('2027-01-05T04:00:00Z')
const entry = { date:'2027-01-10', roomTypeId:'a', previousRank:1, rank:2, label:'B', approvedBy:'test',
  approvedAt:'2027-01-05T01:00:00Z', decision:'UP' as const }
const ranks = ['A','B'].map((label,i)=>({label, rank:i+1, price1P:100+i, updatedAt:new Date(0)}))
const tl = { rankCode:'A', price1P:100, stale:false, capturedAt:now.toISOString(), rateGroupCode:'ガーデンビュー・デラックス' }

it('schedules once on JST Tuesday and isolates tenants',async()=>{
  const a = {channel:'a', lastFetchedAt:null, lastStatus:null, updatedAt:now}
  expect(tuesdayDue(new Date('2027-01-04T14:59:59Z'),[a])).toEqual([])
  expect(tuesdayDue(new Date('2027-01-04T15:00:00Z'),[a])).toEqual(['a'])
  expect(tuesdayDue(new Date('2027-01-05T15:00:00Z'),[a])).toEqual([])
  expect(tuesdayDue(now,[{...a,lastFetchedAt:now},{...a,lastStatus:'FAILED'}])).toEqual([])
  expect(await scheduledOta({hotelId:'prod-haimurubushi-v68075',tenantId:'other'},now)).toEqual([])
})
it('distinguishes confirmed, proposed and conflicting rates',()=>{
  expect(checkChange(entry,ranks,tl,now)).toBe('PREVIEW')
  expect(checkChange(entry,ranks,{...tl,rankCode:'B',price1P:101},now)).toBe('MATCH')
  expect(checkChange(entry,ranks,{...tl,price1P:99},now)).toBe('CONFLICT')
  expect(checkChange({...entry,keep:true},ranks,tl,now)).toBe('KEEP')
  expect(checkChange({...entry,decision:'SET'},ranks,tl,now)).toBe('CHECK_APPROVAL')
  expect(checkChange(entry,[...ranks,ranks[0]],tl,now)).toBe('CHECK_MAPPING')
  for (const bad of [{label:"..."},{price1P:NaN},{updatedAt:new Date(NaN)}])
    expect(checkChange(entry,[{...ranks[0],...bad},ranks[1]],tl,now)).toBe("CHECK_MAPPING")
  for(const change of [{stale:true},{rateGroupCode:'other'},{capturedAt:'2027-01-01'}])
    expect(checkChange(entry,ranks,{...tl,...change},now)).toBe('REFETCH')
})
