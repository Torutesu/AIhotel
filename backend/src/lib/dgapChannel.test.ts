import { expect, it } from 'vitest'
import { validChannelMaster } from './dgapChannel.js'

it('階層ごとの親、桁、重複、分類表を検証し、先頭ゼロと英字を保持する', () => {
  const plan = {channelMode: 'TAP_V14' as const, reservationFormat: 'DGAP_V12',
    channelCodes: ['001','001/02','001/002','001/02/ABC']}
  expect(validChannelMaster(plan)).toBe(true)
  for (const code of ['01','001/','001/02','001/99/123','001/02/ABC/01','001/２２','001/OTA1','001//02','001/02-氏名']) {
    expect(validChannelMaster({...plan, channelCodes: [...plan.channelCodes, code]})).toBe(false)
  }
  expect(validChannelMaster({...plan, channelCodes: []})).toBe(false)
  expect(validChannelMaster({...plan, channelMode: undefined})).toBe(false)
  expect(validChannelMaster({...plan, reservationFormat: 'FULL'})).toBe(false)
  expect(validChannelMaster({...plan, channelSegments: {'002':'GROUP'}})).toBe(false)
  expect(validChannelMaster({...plan, channelSegments: {'001':'GROUP'}})).toBe(true)
})
