import { expect, it } from 'vitest'
import { config } from '../lib/config.js'
import { checkCapturePolicy, watchFormat } from './dgapPolicy.js'

it('全件設定と経路コードは施設固有。変更後の再照合でも未登録値を拒む', () => {
  const plan = {tenantId: 'one', hotelId: 'hotel', reservationFormat: 'FULL' as const,
    channelCodes: ['DIRECT'], emails: [], individualPricing: false}
  config.DGAP_SETTINGS.push(plan)
  try {
    expect(watchFormat('one', 'hotel')).toBe('FULL')
    expect(watchFormat('two', 'hotel')).toBe('DGAP_V12')
    expect(() => checkCapturePolicy('one', 'hotel', 'DGAP_V12', [])).toThrow()
    const rows = [{channel: 'DIRECT'}, {channel: null}]
    expect(() => checkCapturePolicy('one', 'hotel', 'FULL', rows)).not.toThrow()
    plan.channelCodes = []
    expect(() => checkCapturePolicy('one', 'hotel', 'FULL', rows)).toThrow()
  } finally {
    config.DGAP_SETTINGS.pop()
  }
})

it('日別差分の明示設定では不明区分を空欄とし、氏名や未登録コードを保存させない', () => {
  config.DGAP_SETTINGS.push({tenantId: 'one', hotelId: 'hotel', reservationFormat: 'DGAP_V12',
    nightlyRoutes: {FIT: 'INDIVIDUAL'}, emails: [], individualPricing: true})
  try {
    const check = (reservationRoute: string, channelCode?: string) =>
      checkCapturePolicy('one', 'hotel', 'DGAP_V12', [{reservationRoute, channelCode}])
    expect(() => check('FIT')).not.toThrow()
    expect(() => check('')).not.toThrow()
    expect(() => check('未登録氏名')).toThrow()
    expect(() => check('FIT', 'UNKNOWN')).toThrow()
    expect(() => checkCapturePolicy('one', 'hotel', 'FULL', [])).toThrow()
  } finally {
    config.DGAP_SETTINGS.pop()
  }
})

it('階層経路は登録施設のみ許可し、別経路の組合せや区分矛盾を拒否する', () => {
  const common = {tenantId:'one', emails:[], individualPricing:true, nightlyRoutes:{FIT:'INDIVIDUAL' as const}}
  config.DGAP_SETTINGS.push({...common, hotelId:'old'}, {...common, hotelId:'new', reservationFormat:'DGAP_V12',
    channelMode:'TAP_V14', channelCodes:['001','001/AB','002','002/CD'], channelSegments:{'001':'GROUP','002':'INDIVIDUAL'}})
  try {
    const check = (hotel: string, channelCode: string, reservationRoute = 'FIT') =>
      checkCapturePolicy('one', hotel, 'DGAP_V12', [{reservationRoute, channelCode}])
    expect(() => check('new','002/CD')).not.toThrow()
    expect(() => check('old','002/CD')).toThrow()
    expect(() => check('new','002/AB')).toThrow()
    expect(() => check('new','001/AB')).toThrow()
    expect(() => check('new','001/AB','')).not.toThrow()
  } finally {
    config.DGAP_SETTINGS.splice(-2)
  }
})
