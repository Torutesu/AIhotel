import { describe, expect, it } from 'vitest'
import { reconcileChannels } from './channelReconciliation.js'

const scope = { tenantId: 'tenant-test', hotelId: 'hotel-test' }
const rule = { marks: '001', pms: 'A', from: '2025-01-01', through: '2025-12-31', approved: true }
const first = { date: rule.through, roomsSold: 2, revenue: 40000, marks: '001' }
const sample = () => ({
  master: { ...scope, codes: ['A', 'B'] },
  mapping: { ...scope, version: 'test', rows: [rule, { ...rule, marks: '002' },
    { ...rule, pms: 'B', from: '2026-01-01', through: '2026-01-31' }] },
  history: { ...scope, kind: 'MARKS_CHANNEL_ACTUAL',
    rows: [first, { ...first, marks: '002', roomsSold: 1, revenue: 10000 }, { ...first, date: '2026-01-01' }],
    dailyTotals: [{ date: rule.through, roomsSold: 3, revenue: 50000 }, { date: '2026-01-01', roomsSold: 2, revenue: 40000 }],
  },
})
const run = (data: ReturnType<typeof sample>) => reconcileChannels(scope.tenantId, scope.hotelId, data)
describe('旧経路の照合', () => {
  it('統合と期間境界を集計し、現行の事前検証形式だけを返す', () => {
    expect(run(sample()).preview).toEqual({ hotelId: scope.hotelId, dryRun: true, rows: [
      { date: '2025-12-31', channel: 'A', roomsSold: 3, revenue: 50000 },
      { date: '2026-01-01', channel: 'B', roomsSold: 2, revenue: 40000 },
    ] })
  })
  it.each(['mapping', 'history', 'master'] as const)('%s の別施設・別法人を拒否', k => {
    const s = sample()
    s[k].hotelId = 'other'
    expect(() => run(s)).toThrow('対象施設')
    s[k].hotelId = scope.hotelId
    s[k].tenantId = 'other'
    expect(() => run(s)).toThrow('対象施設')
  })
  it('期間重複、未承認、存在しないPMSコードを拒否', () => {
    for (const patch of [{ pms: 'B' }, { approved: false }, { pms: 'missing' }]) {
      const s = sample()
      s.mapping.rows.push({ ...rule, ...patch })
      expect(() => run(s)).toThrow()
    }
  })
  it('先頭ゼロが落ちた経路を名寄せしない', () => {
    const s = sample()
    s.history.rows[0] = { ...first, marks: '1' }
    expect(() => run(s)).toThrow('対応なしの実績行（1始まり） 1')
  })
  it('実績の二重取込、合計欠落、室数・室料の不一致を検出', () => {
    const s = sample()
    s.history.rows.push(first)
    expect(() => run(s)).toThrow('実績重複')
    s.history.rows.pop()
    s.history.dailyTotals.pop()
    expect(() => run(s)).toThrow('日別合計が不足')
    for (const field of ['roomsSold', 'revenue'] as const) {
      const input = sample()
      input.history.dailyTotals[0][field]++
      expect(() => run(input)).toThrow('不一致')
    }
  })
  it('欠測・負値・個人情報の追加列・未来実績を通さない', () => {
    for (const patch of [{ revenue: null }, { revenue: -1 }, { guestName: 'test' }, { date: '2099-01-01' }]) {
      const s = sample()
      Object.assign(s.history.rows[1], patch)
      expect(() => run(s)).toThrow()
    }
  })
})

it('前年照合も承認した階層経路を桁まで区別する', () => {
  const s = sample()
  s.master.codes = ['001/02','001/002']
  s.mapping.rows = s.mapping.rows.map(r => ({...r, pms: r.pms === 'A' ? '001/02' : '001/002'}))
  expect(run(s).preview.rows.map(r => r.channel)).toEqual(['001/02','001/002'])
  s.master.codes.pop()
  expect(() => run(s)).toThrow('未承認・未登録')
})
