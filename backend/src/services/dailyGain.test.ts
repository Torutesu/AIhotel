import { expect, it } from 'vitest'
import { gainAlert } from './dailyGain.js'
const day = {date:'2027-01-02', currentScCapturedAt:'2026-12-30', currentScRankCode:'A',
  recommendedRank:2, predictedAdr:70000, predictedOccupancy:1, onHandRooms:9, totalRooms:10, availableRooms:10,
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
it('客室の一部を止めている日も、予測稼働率は客室数で室数に直す',()=>{
  const closed={date:'2027-01-02',currentScCapturedAt:'2026-12-30',currentScRankCode:'A',recommendedRank:2,predictedAdr:30000,
    predictedOccupancy:0.6,onHandRooms:50,totalRooms:156,availableRooms:100,hasActual:false,recommendationHold:null,currentScStale:false}
  const alert=(change={})=>gainAlert('prod-haimurubushi','prod-haimurubushi-v68075',{...closed,...change},
    [{label:'A',rank:1,price1P:27000},{label:'B',rank:2,price1P:30000}],0)
  expect(alert()?.title).toContain('132,000') // (94-50)室 × 3,000円
  expect(alert({predictedOccupancy:1})?.title).toContain('150,000') // 販売可能な100室で頭打ち
})
