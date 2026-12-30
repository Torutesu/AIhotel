import { expect, it } from 'vitest'
import { gainAlert } from './dailyGain.js'
const day = {date:'2027-01-02', currentScCapturedAt:'2026-12-30', currentScRankCode:'A',
  recommendedRank:2, predictedAdr:70000, predictedOccupancy:1, onHandRooms:9, availableRooms:10,
  hasActual:false, recommendationHold:null, currentScStale:false}
const ranks = [{label:'A',rank:1,price1P:10000},{label:'B',rank:2,price1P:70000}]
const check = (price:number, change = {}, t='prod-haimurubushi', h='prod-haimurubushi-v68075') =>
  gainAlert(t,h,{...day,...change,predictedAdr:price},[ranks[0],{...ranks[1],price1P:price}],1)
it('counts only unsold rooms, includes exactly 60000 and above',()=>{
  expect(check(69999)).toBeNull()
  expect(check(70000)).toMatchObject({level:5,ruleKey:'DAILY_GAIN:2027-01-02',title:expect.stringContaining('60,000')})
  expect(check(70001)?.title).toContain('60,001')
})
it('does not apply across hotels or tenants',()=>{
  expect(check(70000,{},'other')).toBeNull()
  expect(check(70000,{},undefined,'other')).toBeNull()
})
it('suppresses stale, ambiguous, unavailable and held data',()=>{
  for(const x of [{currentScStale:true},{currentScRankCode:'X'},{onHandRooms:null},{onHandRooms:10},
    {recommendationHold:'未着'},{currentScCapturedAt:null},{hasActual:true},{recommendedRank:1}])
    expect(check(70000,x)).toBeNull()
})
