import { describe, it, expect } from 'vitest'
import { applyRankApproval, withPreviousDayRanks, demandAlertForOccupancy, highestDemandAlert, toRoomTypeDay } from '@shared/pricing'
import type { RankApprovalState } from '@shared/types'
const empty: RankApprovalState = { hotelId:'h1', year:2030, month:2, version:0, entries:[] }
const cell = {date:'2030-02-10',roomTypeId:'r1',rank:40}
const labels = {40:'40',80:'80',100:'100'}
const first = applyRankApproval(empty,[cell],labels,'A','2030-02-01T14:59:59Z')
const second = applyRankApproval(first,[{...cell,rank:80}],labels,'B','2030-02-01T15:00:00Z')
const third = applyRankApproval(second,[{...cell,rank:100}],labels,'B','2030-02-01T16:00:00Z')
const history = [{at:first.entries[0].approvedAt,before:empty,after:first},{at:second.entries[0].approvedAt,before:first,after:second},{at:third.entries[0].approvedAt,before:second,after:third}]
describe('前日終了時点の承認状態',()=>{
 it('JST境界直前と直後を分け、当日複数回承認しても前日値は変わらない',()=>{
  const result=withPreviousDayRanks(third,history,new Date('2030-02-01T17:00:00Z'))
  expect(result.previousDay?.date).toBe('2030-02-01')
  expect(result.previousDay?.entries?.[0].rank).toBe(40)
  expect(result.entries[0].rank).toBe(100)
 })
 it('翌日以降は直近の確定値を引き継ぐ',()=>{
  expect(withPreviousDayRanks(third,history,new Date('2030-02-05T00:00:00Z')).previousDay?.entries?.[0].rank).toBe(100)
 })
 it('初回承認は前日未設定、欠けた履歴は不明として扱う',()=>{
  expect(withPreviousDayRanks(first,[history[0]],new Date('2030-02-01T14:59:59Z')).previousDay?.entries).toEqual([])
  expect(withPreviousDayRanks(second,[],new Date('2030-02-01T17:00:00Z')).previousDay?.entries).toBeNull()
 })
 it('別ホテル・別月の履歴を混ぜず、未変更の古い確定値は使える',()=>{
  const foreign={...history[0],after:{...first,hotelId:'h2'}}
  expect(withPreviousDayRanks(second,[foreign],new Date('2030-02-01T17:00:00Z')).previousDay?.entries).toBeNull()
  expect(withPreviousDayRanks(first,[],new Date('2030-02-03T00:00:00Z')).previousDay?.entries).toEqual(first.entries)
 })
})
describe('部屋タイプごとの需要アラート',()=>{
 it('既存閾値の境界・欠損値を判定する',()=>{
  expect([null,NaN,0.5,0.65,0.8,0.9,0.91].map(demandAlertForOccupancy)).toEqual([null,null,'E','D','C','B','A'])
 })
 it('タイプごとの予測を使い、ALLには最上位を出す',()=>{
  const day={predictedOccupancy:0.7,predictedAdr:10000,recommendedPrice:10000}
  const values=[0.8,0.2].map(roomShare=>toRoomTypeDay(day,{count:50,hotelRooms:100,mix:{roomShare,adrRatio:1},actual:null}).demandLevel)
  expect(values).toEqual(['A','E'])
  expect(highestDemandAlert(values)).toBe('A')
  expect(highestDemandAlert([null,null])).toBeNull()
 })
})

describe('承認判断と実際の前回値', () => {
 it('初回・UP・DOWN・KEEPを保存し、前日比較とは混同しない', () => {
  expect(first.entries[0]).toMatchObject({decision:'SET'})
  expect(second.entries[0]).toMatchObject({decision:'UP',previousRank:40})
  const down=applyRankApproval(second,[cell],labels,'C','2030-02-02T01:00:00Z')
  expect(down.entries[0]).toMatchObject({decision:'DOWN',previousRank:80,approvedBy:'C'})
  const keep=applyRankApproval(down,[{...cell,keep:true}],labels,'D','2030-02-02T02:00:00Z')
  expect(keep.entries[0]).toMatchObject({decision:'KEEP',previousRank:40,rank:40,approvedBy:'D'})
  expect(keep.version).toBe(down.version+1)
 })
})
