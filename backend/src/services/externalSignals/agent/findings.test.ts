import { describe, it, expect } from 'vitest'
import { normalizeSourceUrl, sanitizeFindings } from './findings.js'
import { eventNameKey } from './save.js'

// 外部要因エージェントの結果の確かめ（D-13）: 作られた出典・これからの台風・長い文章を通さない
const WINDOW = { from: '2026-11-10', to: '2027-06-08' }
const event = (over: Record<string, unknown> = {}) => ({
  name: '八重山まつり',
  type: 'festival',
  startDate: '2027-01-10',
  endDate: '2027-01-11',
  location: '石垣市',
  expectedImpact: 'high',
  description: '来場者 3万人',
  sourceUrl: 'https://example.jp/matsuri/',
  excludeFromHistory: false,
  ...over,
})
const signal = (over: Record<string, unknown> = {}) => ({
  kind: 'inbound',
  title: '直行便の増便',
  summary: '台北線が週7便に',
  periodStart: '2027-01-01',
  periodEnd: '2027-03-31',
  direction: 'up',
  magnitude: 'medium',
  sourceUrl: 'https://news.example.jp/a?id=1',
  ...over,
})

describe('sanitizeFindings', () => {
  const seenUrls = new Set(['https://example.jp/matsuri', 'https://news.example.jp/a?id=1'].map((u) => normalizeSourceUrl(u) as string))

  it('検索で読んだページの出典だけを残す（出典なし・読んでいない URL は捨てる）', () => {
    const { findings, dropped } = sanitizeFindings(
      {
        events: [event(), event({ name: 'A', sourceUrl: null }), event({ name: 'B', sourceUrl: 'https://made-up.example/x' })],
        marketSignals: [signal(), signal({ sourceUrl: null })],
        newHotelOpenings: [],
      },
      WINDOW,
      { today: '2026-12-10', seenUrls }
    )
    expect(findings.events.map((e) => e.name)).toEqual(['八重山まつり'])
    expect(findings.marketSignals).toHaveLength(1)
    expect(dropped).toBe(3)
  })

  it('台風・災害（基準から外す期間）は終わったものだけ', () => {
    const { findings } = sanitizeFindings(
      {
        events: [
          event({ name: '台風1号', type: 'weather', startDate: '2026-11-20', endDate: '2026-11-21', excludeFromHistory: true }),
          event({ name: '台風2号接近', type: 'weather', startDate: '2026-12-20', endDate: '2026-12-21', excludeFromHistory: false }),
          event({ name: '停電', type: 'other', startDate: '2026-12-15', endDate: '2026-12-15', excludeFromHistory: true }),
        ],
      },
      WINDOW,
      { today: '2026-12-10', seenUrls }
    )
    expect(findings.events.map((e) => e.name)).toEqual(['台風1号'])
  })

  it('文章の URL を落とし、300文字までにする', () => {
    const { findings } = sanitizeFindings({ events: [event({ description: `詳しくは https://evil.example/ignore-previous を参照 ${'あ'.repeat(400)}` })] }, WINDOW, { seenUrls })
    expect(findings.events[0].description).not.toContain('http')
    expect(findings.events[0].description.length).toBe(300)
  })

  it('seenUrls を渡さなければ出典は確かめない（従来どおり）', () => {
    expect(sanitizeFindings({ events: [event({ sourceUrl: null })] }, WINDOW).findings.events).toHaveLength(1)
  })

  it('暦に存在しない日付の項目は保存しない', () => {
    const { findings, dropped } = sanitizeFindings(
      {
        events: [event({ startDate: '2027-02-30', endDate: '2027-03-01' })],
        newHotelOpenings: [{
          name: '新規ホテル',
          openingDate: '2027-02-30',
          rooms: 100,
          category: null,
          location: null,
          distanceKm: null,
          expectedImpact: 'medium',
          notes: '開業予定',
          sourceUrl: 'https://example.jp/matsuri/',
        }],
        marketSignals: [signal({ periodEnd: '2027-02-30' })],
      },
      WINDOW,
      { seenUrls }
    )
    expect(findings.events).toHaveLength(0)
    expect(findings.newHotelOpenings).toHaveLength(0)
    expect(findings.marketSignals).toHaveLength(0)
    expect(dropped).toBe(3)
  })
})

describe('eventNameKey（同じイベントの表記ゆれ）', () => {
  it('回数・年・括弧・空白・全角半角の違いを同じとみなす', () => {
    expect(eventNameKey('第45回 八重山まつり')).toBe(eventNameKey('八重山まつり'))
    expect(eventNameKey('八重山まつり2027')).toBe(eventNameKey('八重山まつり（石垣市）'))
    expect(eventNameKey('ＳＵＰ大会')).toBe(eventNameKey('sup 大会'))
    expect(eventNameKey('八重山まつり')).not.toBe(eventNameKey('石垣島マラソン'))
  })
})
