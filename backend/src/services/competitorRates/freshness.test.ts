import { expect, it } from 'vitest'
import { parseOwnRates, rateStatus } from './freshness.js'

it('売止・再取得失敗・未来時刻・48時間超過を比較から除外する',()=>{
  const now = new Date('2026-12-17T12:00Z')
  const rate = {date:new Date('2026-12-18'),observedAt:new Date('2026-12-15T12:00Z')}
  expect(rateStatus(rate,now)).toBe('ok')
  expect(rateStatus({...rate,reliability:'low'},now)).toBe('unverified')
  expect(rateStatus({...rate,soldOut:true},now)).toBe('soldOut')
  expect(rateStatus({...rate,observedAt:new Date(+now+1)},now)).toBe('stale')
  expect(rateStatus(rate,new Date(+now+1))).toBe('stale')
})
it('自館公開料金はホテルとテナントを二重照合する',()=>{
  const rates={'2026-12-18':{observedAt:'2026-12-17T12:00Z',price:41000}}
  const text=JSON.stringify({hotelId:'h1',tenantId:'t1',code:'1234567',source:'jtb',rates})
  expect(parseOwnRates(text,'h2','t1')).toEqual({})
  expect(parseOwnRates(text,'h1','t2')).toEqual({})
  expect(parseOwnRates(text,'h1','t1')).toEqual(rates)
})
