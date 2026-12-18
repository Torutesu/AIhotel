import { describe, it, expect } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import { RankTotalComparison } from './rank-total-comparison'
import { dayMetric, totalMetrics } from './rank-comparison'
import type { PricingCalendarDay } from '@/lib/api'
import type { PriceRank } from '@shared/types'

const day = (date: string) => ({date,budgetRooms:50,budgetRevenue:500000,onHandRooms:30,currentRevenue:300000,predictedOccupancy:0.5,predictedAdr:10000,expectedRevenue:500000,recommendedRank:1,recommendedPrice:10000} as PricingCalendarDay)
const days = [day('2027-01-01'),day('2027-01-02')]
const props = {days,totalRooms:100,today:'2027-01-01',filter:'all',calendars:[{hotelId:'h',year:2027,month:1,roomTypeId:'t',totalRooms:100,calendar:days}],ranks:[{rank:1,price1P:10000},{rank:2,price1P:20000}] as PriceRank[],approvals:{hotelId:'h',year:2027,month:1,version:0,entries:[]},drafts:{},elasticity:1}

describe('TOTAL比較の操作', () => {
  it('現在値のADRは室料の分かる室数で出し、稼働率は全予約室数で出す', () => {
    const d = { ...day('2027-01-01'), onHandRooms: 50, currentRevenue: 500_000, currentRevenueRooms: 40 }
    expect(totalMetrics([dayMetric(d, 100, 'current')])).toMatchObject({ adr: 12_500, occupancy: 0.5, revenue: 500_000 })
  })

  it('月合計・選択日の切替と下書き取消を反映する', () => {
    const {rerender} = render(<RankTotalComparison {...props} />)
    const row = () => within(screen.getByRole('row',{name:/変更後の見込み/})).getAllByRole('cell').map(c=>c.textContent)
    expect(row().join(' ')).toContain('1,000,000')
    fireEvent.change(screen.getByRole('combobox',{name:'TOTAL比較の対象'}),{target:{value:'2027-01-01'}})
    expect(row().join(' ')).toContain('500,000')
    rerender(<RankTotalComparison {...props} drafts={{'2027-01-01|t':{date:'2027-01-01',roomTypeId:'t',rank:2}}} />)
    expect(row().join(' ')).toContain('600,000')
    rerender(<RankTotalComparison {...props} totalRooms={200} drafts={{'2027-01-01|t':{date:'2027-01-01',roomTypeId:'t',rank:2}}} />)
    expect(row()).toEqual(['未取得','未取得','未取得'])
    rerender(<RankTotalComparison {...props} />)
    expect(row().join(' ')).toContain('500,000')
  })

  it('タイプ別のAI予測は販売可能室数ベースの稼働率から室数へ戻す', () => {
    // 30室のタイプで15室停止。APIの予測稼働率80%は販売可能な15室に対する値なので、12室・ADR 1万円。
    // TOTAL比較に出す予測稼働率はタイプの客室数30室ベースで40%
    const closedDay = { ...day('2027-01-01'), availableRooms: 15, predictedOccupancy: 0.8, expectedRevenue: 120_000 }
    render(<RankTotalComparison {...props} filter="t" calendars={[{ ...props.calendars[0], totalRooms: 30, calendar: [closedDay] }]} />)
    const cells = within(screen.getByRole('row', { name: /推奨時の見込み/ })).getAllByRole('cell').map((c) => c.textContent)
    expect(cells[0]).toBe('¥10,000')
    expect(cells[1]).toBe('40.0%')
  })

  it('タイプ別の変更後試算も販売可能室数ベースの予測から室数へ戻す', () => {
    // 15室販売可で予測80%・1万円。2万円へ上げると弾力性1で40%・6室・12万円
    const closedDay = {
      ...day('2027-01-01'), availableRooms: 15, predictedOccupancy: 0.8, predictedAdr: 10_000,
      recommendedPrice: 10_000, onHandRooms: 0,
    }
    render(<RankTotalComparison
      {...props}
      filter="t"
      calendars={[{ ...props.calendars[0], totalRooms: 30, calendar: [closedDay] }]}
      drafts={{ '2027-01-01|t': { date: '2027-01-01', roomTypeId: 't', rank: 2 } }}
    />)
    const cells = within(screen.getByRole('row', { name: /変更後の見込み/ })).getAllByRole('cell').map((c) => c.textContent)
    expect(cells).toEqual(['¥20,000', '20.0%', '¥120,000'])
  })

  it('現在値の稼働率は販売可能室数で出す', () => {
    // 30室のタイプで15室停止し、12室売れている日は80%。客室数30室で割ると40%に低く出る
    const closedDay = { ...day('2027-01-01'), availableRooms: 15, onHandRooms: 12, currentRevenue: 120_000, currentRevenueRooms: 12 }
    render(<RankTotalComparison {...props} filter="t" calendars={[{ ...props.calendars[0], totalRooms: 30, calendar: [closedDay] }]} />)
    const cells = within(screen.getByRole('row', { name: /現在（実績・予約）/ })).getAllByRole('cell').map((c) => c.textContent)
    expect(cells[1]).toBe('80.0%')
  })
})
