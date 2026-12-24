import { expect, it } from 'vitest'
import { individualDemand } from './individualDemand.js'
it('個人確認済みだけを使い、団体・未確認・キャンセルで推奨用の室数やADRを変えない', () => {
  const start = new Date('2026-12-18')
  const r = { checkInDate: new Date('2026-12-17'), bookedDate: new Date('2026-12-01'), cancelledDate: null,
    noShow: false, nights: 2, rooms: 2, guests: 3, revenue: 80000, segment: 'INDIVIDUAL', individualConfirmed: true }
  const one = individualDemand([r], start, start, start, 100)
  expect(one.partyHistory).toEqual([{date: r.checkInDate, guests: 3, soldRooms: 2}])
  expect(one.adrHistory[0].adr).toBe(20000)
  expect(one.history[0].occupancy).toBe(0.02)
  expect(one.curveByStayDate.get(+start)?.[0].roomsBooked).toBe(2)
  expect(individualDemand([r, {...r, rooms: 90, segment: 'GROUP'}, {...r, individualConfirmed: false},
    {...r, cancelledDate: new Date('2026-12-02')}], start, start, start, 100)).toEqual(one)
  expect(individualDemand([{...r, segment:'GROUP'}], start, start, start, 100).supported.size).toBe(0)
})
