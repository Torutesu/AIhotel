import { describe, it, expect } from 'vitest'
import Anthropic from '@anthropic-ai/sdk'
import { resolveChatFocus, summarizeRevenueForAdr } from './chatFacts.js'
import { mapChatError } from '../aiChat.js'
import { ApiError } from '../../middlewares/errorHandler.js'

const TODAY = new Date(Date.UTC(2026, 11, 10)) // 2026-12-10（木）
const range = (q: string, ui?: { year?: number; month?: number; tab?: string }) => {
  const f = resolveChatFocus(q, ui, TODAY)
  return `${f.from.toISOString().slice(0, 10)}..${f.to.toISOString().slice(0, 10)}`
}

describe('resolveChatFocus（質問から見る期間を決める）', () => {
  it('日付はその前後3日。年の無い日付は近い先の年にする', () => {
    expect(range('12/20の残室は？')).toBe('2026-12-17..2026-12-23')
    expect(range('1月3日はどう？')).toBe('2026-12-31..2027-01-06')
    expect(range('１２／２５は？')).toBe('2026-12-22..2026-12-28')
    expect(range('2027年2月1日')).toBe('2027-01-29..2027-02-04')
  })
  it('ありえない日付は日付として扱わない', () => {
    expect(range('2/30の予約')).toBe('2026-12-10..2026-12-23')
    expect(range('2月30日の予約')).toBe('2027-02-01..2027-02-28')
  })
  it('月はその月。12月に聞く「1月」は来年、「11月」は今年', () => {
    expect(range('1月の団体は？')).toBe('2027-01-01..2027-01-31')
    expect(range('11月の実績')).toBe('2026-11-01..2026-11-30')
    expect(range('来月の見通し')).toBe('2027-01-01..2027-01-31')
    expect(range('先月はどうだった？')).toBe('2026-11-01..2026-11-30')
    expect(range('今月は予算に届きそう？')).toBe('2026-12-01..2026-12-31')
  })
  it('連休の呼び名', () => {
    expect(range('年末年始の残室')).toBe('2026-12-26..2027-01-05')
    expect(range('GWの価格')).toBe('2027-04-26..2027-05-07')
  })
  it('明日・来週', () => {
    expect(range('明日の予約は？')).toBe('2026-12-11..2026-12-11')
    expect(range('来週の需要')).toBe('2026-12-14..2026-12-20')
  })
  it('続きの質問は、前の質問の期間を引き継ぐ', () => {
    const f = resolveChatFocus(['12/20の残室は？', 'その翌日は？'], undefined, TODAY)
    expect(f.from.toISOString().slice(0, 10)).toBe('2026-12-17')
    expect(f.reason).toContain('前の質問から')
    expect(range('1月の団体は？')).toBe('2027-01-01..2027-01-31')
  })
  it('期間の言葉が無ければ画面の月、それも無ければ今日から14日', () => {
    expect(range('価格を上げるべき日は？', { year: 2027, month: 3 })).toBe('2027-03-01..2027-03-31')
    expect(range('価格を上げるべき日は？')).toBe('2026-12-10..2026-12-23')
    expect(range('価格を上げるべき日は？', { year: 2026, month: 12 })).toBe('2026-12-10..2026-12-23')
  })
})

describe('summarizeRevenueForAdr（前月の室料とADRの分母）', () => {
  it('室料の無い日はADRの分母に入れず、室数の分からない室料はADRの分子に入れない', () => {
    expect(
      summarizeRevenueForAdr([
        { soldRooms: 50, totalRevenue: 500_000 },
        { soldRooms: 50, totalRevenue: null },
        { soldRooms: null, totalRevenue: 30_000 },
      ])
    ).toEqual({ revenue: 530_000, revenueForAdr: 500_000, revenueRooms: 50 })
  })
})

describe('mapChatError（Claude API のエラーを利用者向けに直す）', () => {
  it('タイムアウトは 504、混雑は 503、ほかの API エラーは 502', () => {
    expect(mapChatError(new Anthropic.APIConnectionTimeoutError())?.statusCode).toBe(504)
    expect(mapChatError(new Anthropic.RateLimitError(429, undefined, 'rate', new Headers()))?.statusCode).toBe(503)
    expect(mapChatError(new Anthropic.InternalServerError(529, undefined, 'overloaded', new Headers()))?.statusCode).toBe(503)
    const billing = mapChatError(new Anthropic.BadRequestError(400, undefined, 'Your credit balance is too low to access the Anthropic API.', new Headers()))
    expect(billing?.statusCode).toBe(503)
    expect(billing?.message).toContain('明日の残室と推奨ランク')
    expect(billing?.message).not.toContain('credit balance')
    expect(mapChatError(new Anthropic.BadRequestError(400, undefined, 'bad', new Headers()))?.statusCode).toBe(502)
  })
  it('ApiError はそのまま、ほかの例外は直さない', () => {
    const e = new ApiError(404, 'x')
    expect(mapChatError(e)).toBe(e)
    expect(mapChatError(new Error('db'))).toBeNull()
  })
})
