import { describe, it, expect } from 'vitest'
import { lastYearOf, passwordDaysLeft, promotionSeriesKey } from './otaPromotionService.js'

const d = (s: string) => new Date(`${s}T00:00:00Z`)
const promo = (id: string, name: string, start: string, participation = 'JOINED', lastYearParticipation: string | null = null) => ({
  id,
  channel: '楽天トラベル',
  name,
  startDate: d(start),
  participation,
  lastYearParticipation,
})

describe('promotionSeriesKey', () => {
  it('年と空白・全角半角の違いを除いて同じ販促とみなす', () => {
    expect(promotionSeriesKey('楽天トラベル', '楽天スーパーSALE 2029')).toBe(promotionSeriesKey('楽天トラベル', '楽天スーパーＳＡＬＥ2030年'))
    expect(promotionSeriesKey('楽天トラベル', '冬セール')).not.toBe(promotionSeriesKey('じゃらん', '冬セール'))
  })
})

describe('lastYearOf', () => {
  it('取り込んだ値があればそれを使う', () => {
    expect(lastYearOf(promo('a', 'X', '2030-12-01', 'JOINED', 'DECLINED'), [])).toEqual({ value: 'DECLINED', source: 'imported' })
  })
  it('前年（300〜430日前）の同じ名前の販促から出す', () => {
    const all = [promo('old', 'SALE 2029', '2029-12-01', 'DECLINED'), promo('older', 'SALE 2028', '2028-12-01', 'JOINED')]
    expect(lastYearOf(promo('a', 'SALE 2030', '2030-12-01'), all)).toEqual({ value: 'DECLINED', source: 'matched' })
  })
  it('なければ「なし」', () => {
    expect(lastYearOf(promo('a', 'SALE 2030', '2030-12-01'), [promo('b', 'SALE 2030 第2弾', '2029-12-01')])).toEqual({ value: 'NONE', source: 'none' })
  })
})

describe('passwordDaysLeft', () => {
  it('今日から期限までの日数', () => {
    expect(passwordDaysLeft(d('2030-01-15'), d('2030-01-01'))).toBe(14)
    expect(passwordDaysLeft(null, d('2030-01-01'))).toBeNull()
  })
})
