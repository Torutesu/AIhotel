import { describe, it, expect } from 'vitest'
import {
  COMPETITOR_PRICE_MAX_AGE_HOURS,
  OCCUPANCY_ONLY_WEIGHTS,
  applyRankGuardrails,
  blendRanksByStrategy,
  computeAdrRank,
  computeCompetitorRank,
  computeGuestsPerRoom,
  computePredictedAdr,
  roomPriceAt,
  mapPriceToRank,
  resolveCompetitorOccupancy,
  type AdrRecord,
  type CompetitorPriceRecord,
  type RankPrice,
  resolvePriceBounds,
} from './strategyWeighting.js'

// UTC固定の日付ヘルパー（タイムゾーン依存の失敗を避ける）
function d(y: number, m: number, day: number): Date {
  return new Date(Date.UTC(y, m - 1, day))
}

// rank 1 = 10000円, rank 2 = 20000円 ... rank 5 = 50000円
const RANKS: RankPrice[] = [1, 2, 3, 4, 5].map((rank) => ({ rank, price: rank * 10_000 }))

it('時刻が未来の観測とゼロ・異常値を除き、48時間の境界は採用する', () => {
  const date = d(2026,12,16)
  const now = d(2026,12,12)
  const rows = [0, -1, NaN, 50000, 20000].map((price, i) => ({
    price, date, observedAt: new Date(now.getTime() + (i === 3 ? 1 : -48 * 3600000)),
  }))
  expect(computeCompetitorRank(rows, date, RANKS, { now })).toMatchObject({ count: 1, median: 20000, rank: 2 })
})

describe('mapPriceToRank', () => {
  it('最も近い価格のランクを返す', () => {
    expect(mapPriceToRank(31_000, RANKS)).toBe(3)
    expect(mapPriceToRank(48_000, RANKS)).toBe(5)
  })

  it('同着の場合は安い側のランクを採用する（意図しない値上げ方向への丸めを防ぐ）', () => {
    // 15000 は rank1(10000) と rank2(20000) の中間
    expect(mapPriceToRank(15_000, RANKS)).toBe(1)
  })

  it('ランクが未設定なら null を返す', () => {
    expect(mapPriceToRank(10_000, [])).toBeNull()
  })
})

describe('computeAdrRank', () => {
  it('直近窓内の同曜日ADR平均に対応するランクを返す', () => {
    // target = 2026-07-10 (金)
    const target = d(2026, 7, 10)
    const history: AdrRecord[] = [
      { date: d(2026, 7, 3), adr: 40_000 }, // 金（窓内）
      { date: d(2026, 6, 26), adr: 40_000 }, // 金（窓内）
      { date: d(2026, 7, 9), adr: 10_000 }, // 木（曜日不一致 → 同曜日があるため不使用）
    ]
    expect(computeAdrRank(history, target, RANKS)).toBe(4)
  })

  it('同曜日の実績が無ければ窓内全体の平均にフォールバックする', () => {
    const target = d(2026, 7, 10)
    const history: AdrRecord[] = [
      { date: d(2026, 7, 8), adr: 20_000 }, // 水
      { date: d(2026, 7, 9), adr: 20_000 }, // 木
    ]
    expect(computeAdrRank(history, target, RANKS)).toBe(2)
  })

  it('窓内に実績が無ければ null を返す（ADR観点を合成から除外する）', () => {
    const target = d(2026, 7, 10)
    const history: AdrRecord[] = [{ date: d(2026, 1, 1), adr: 50_000 }]
    expect(computeAdrRank(history, target, RANKS)).toBeNull()
  })

  it('対象日以降の実績は使用しない', () => {
    const target = d(2026, 7, 10)
    const history: AdrRecord[] = [{ date: d(2026, 7, 11), adr: 50_000 }]
    expect(computeAdrRank(history, target, RANKS)).toBeNull()
  })
})

describe('computeCompetitorRank', () => {
  const NOW = new Date('2026-07-01T12:00:00Z')
  const fresh = new Date('2026-07-01T03:00:00Z') // 9時間前
  const opts = { now: NOW }

  it('対象日の競合価格の中央値に対応するランクを返す', () => {
    const target = d(2026, 7, 10)
    const prices: CompetitorPriceRecord[] = [
      { date: target, price: 20_000, observedAt: fresh },
      { date: target, price: 40_000, observedAt: fresh },
      { date: d(2026, 7, 11), price: 50_000, observedAt: fresh }, // 別日 → 除外
    ]
    const result = computeCompetitorRank(prices, target, RANKS, opts)
    expect(result).toMatchObject({ rank: 3, median: 30_000, count: 2, excluded: null })
  })

  it('1社だけ極端に高くても中央値なので引きずられない', () => {
    const target = d(2026, 7, 10)
    const prices: CompetitorPriceRecord[] = [
      { date: target, price: 20_000, observedAt: fresh },
      { date: target, price: 21_000, observedAt: fresh },
      { date: target, price: 200_000, observedAt: fresh },
    ]
    expect(computeCompetitorRank(prices, target, RANKS, opts).rank).toBe(2)
  })

  it('対象日の競合価格が無ければ null（no_data）を返す', () => {
    const target = d(2026, 7, 10)
    const prices: CompetitorPriceRecord[] = [{ date: d(2026, 7, 11), price: 50_000, observedAt: fresh }]
    expect(computeCompetitorRank(prices, target, RANKS, opts)).toMatchObject({ rank: null, excluded: 'no_data' })
  })

  it(`取得から${COMPETITOR_PRICE_MAX_AGE_HOURS}時間を超えた値は使わない（#9）`, () => {
    const target = d(2026, 7, 10)
    const stale = new Date(NOW.getTime() - (COMPETITOR_PRICE_MAX_AGE_HOURS + 1) * 3_600_000)
    const prices: CompetitorPriceRecord[] = [
      { date: target, price: 50_000, observedAt: stale },
      { date: target, price: 20_000, observedAt: fresh },
    ]
    expect(computeCompetitorRank(prices, target, RANKS, opts)).toMatchObject({ rank: 2, count: 1 })
    expect(computeCompetitorRank([prices[0]], target, RANKS, opts)).toMatchObject({ rank: null, excluded: 'stale' })
  })

  it('相対ポジション: +50% なら中央値の1.5倍に近いランクを狙う（#17）', () => {
    const target = d(2026, 7, 10)
    const prices: CompetitorPriceRecord[] = [{ date: target, price: 20_000, observedAt: fresh }]
    expect(computeCompetitorRank(prices, target, RANKS, { ...opts, offsetPct: 50 }).rank).toBe(3)
    expect(computeCompetitorRank(prices, target, RANKS, { ...opts, offsetPct: -50 }).rank).toBe(1)
  })
})

describe('applyRankGuardrails (#17)', () => {
  const base = { minRank: null, maxRank: null, maxDailyRankChange: 3, hysteresisRanks: 1 }

  it('下限が料金表の段階数を超えていても、段階数の中に収める（80段階なのに R90 を推奨しない）', () => {
    const result = applyRankGuardrails({ rank: 40, previousRank: null, guardrails: { ...base, minRank: 90 }, maxRank: 80 })
    expect(result.rank).toBe(80)
  })

  it('前回との差がヒステリシス以内なら前回のまま据え置く', () => {
    const result = applyRankGuardrails({ rank: 11, previousRank: 10, guardrails: base, maxRank: 40 })
    expect(result).toEqual({ rank: 10, applied: [{ key: 'hysteresis', from: 11, to: 10 }] })
  })

  it('前回から動かせるのは maxDailyRankChange まで', () => {
    expect(applyRankGuardrails({ rank: 20, previousRank: 10, guardrails: base, maxRank: 40 }).rank).toBe(13)
    expect(applyRankGuardrails({ rank: 2, previousRank: 10, guardrails: base, maxRank: 40 }).rank).toBe(7)
  })

  it('下限・上限は最後に必ずかかる（前回の推奨が無い初回も）', () => {
    const g = { ...base, minRank: 5, maxRank: 30 }
    expect(applyRankGuardrails({ rank: 2, previousRank: null, guardrails: g, maxRank: 40 })).toEqual({
      rank: 5,
      applied: [{ key: 'minRank', from: 2, to: 5 }],
    })
    expect(applyRankGuardrails({ rank: 35, previousRank: null, guardrails: g, maxRank: 40 }).rank).toBe(30)
    // 上限は料金ランクの最大値も超えない
    expect(applyRankGuardrails({ rank: 50, previousRank: null, guardrails: { ...base, maxRank: 45 }, maxRank: 40 }).rank).toBe(40)
  })

  it('制限なし・ヒステリシス0なら計算どおり', () => {
    const g = { minRank: null, maxRank: null, maxDailyRankChange: null, hysteresisRanks: 0 }
    expect(applyRankGuardrails({ rank: 30, previousRank: 10, guardrails: g, maxRank: 40 })).toEqual({ rank: 30, applied: [] })
  })
})

describe('resolveCompetitorOccupancy (#17)', () => {
  it('設定があればそれを使い、無ければホテルタイプから決める', () => {
    expect(resolveCompetitorOccupancy(2, 'LIMITED_SERVICE')).toBe(2)
    expect(resolveCompetitorOccupancy(null, 'LIMITED_SERVICE')).toBe(1)
    expect(resolveCompetitorOccupancy(null, 'RYOKAN')).toBe(2)
    expect(resolveCompetitorOccupancy(null, 'RESORT')).toBe(2)
    expect(resolveCompetitorOccupancy(null, null)).toBe(1)
  })
})

describe('blendRanksByStrategy', () => {
  it('3観点すべて揃っていれば重みどおりに加重平均する', () => {
    const result = blendRanksByStrategy({
      occupancyRank: 10,
      adrRank: 20,
      competitorRank: 30,
      weights: { weightOccupancy: 40, weightAdr: 40, weightCompetitor: 20 },
      maxRank: 40,
    })
    // (10*40 + 20*40 + 30*20) / 100 = 18
    expect(result.rank).toBe(18)
    expect(result.effectiveWeights).toEqual({ weightOccupancy: 40, weightAdr: 40, weightCompetitor: 20 })
  })

  it('重みを変えれば推奨ランクが変わる（F-DP-02 が価格算出に接続されていることの確認）', () => {
    const base = {
      occupancyRank: 10,
      adrRank: 30,
      competitorRank: 30,
      maxRank: 40,
    }
    const occupancyHeavy = blendRanksByStrategy({
      ...base,
      weights: { weightOccupancy: 100, weightAdr: 0, weightCompetitor: 0 },
    })
    const adrHeavy = blendRanksByStrategy({
      ...base,
      weights: { weightOccupancy: 0, weightAdr: 100, weightCompetitor: 0 },
    })

    expect(occupancyHeavy.rank).toBe(10)
    expect(adrHeavy.rank).toBe(30)
    expect(occupancyHeavy.rank).not.toBe(adrHeavy.rank)
  })

  it('データが無い観点は除外し、残りの重みを按分する', () => {
    const result = blendRanksByStrategy({
      occupancyRank: 10,
      adrRank: null, // ADR実績なし
      competitorRank: 30,
      weights: { weightOccupancy: 40, weightAdr: 40, weightCompetitor: 20 },
      maxRank: 40,
    })
    // ADRを除外 → 稼働率40 : 競合20 を按分 → (10*40 + 30*20) / 60 ≒ 16.67 → 17
    expect(result.rank).toBe(17)
    expect(result.components.adr).toBeNull()
    expect(result.effectiveWeights.weightAdr).toBe(0)
    expect(
      result.effectiveWeights.weightOccupancy + result.effectiveWeights.weightCompetitor
    ).toBe(100)
  })

  it('競合価格が無い日でもランクを引き下げない', () => {
    const withCompetitor = blendRanksByStrategy({
      occupancyRank: 30,
      adrRank: 30,
      competitorRank: 30,
      weights: { weightOccupancy: 40, weightAdr: 40, weightCompetitor: 20 },
      maxRank: 40,
    })
    const withoutCompetitor = blendRanksByStrategy({
      occupancyRank: 30,
      adrRank: 30,
      competitorRank: null,
      weights: { weightOccupancy: 40, weightAdr: 40, weightCompetitor: 20 },
      maxRank: 40,
    })
    expect(withoutCompetitor.rank).toBe(withCompetitor.rank)
  })

  it('有効な観点が1つも無ければ稼働率観点のランクを採用する', () => {
    const result = blendRanksByStrategy({
      occupancyRank: 25,
      adrRank: null,
      competitorRank: null,
      weights: { weightOccupancy: 0, weightAdr: 60, weightCompetitor: 40 },
      maxRank: 40,
    })
    expect(result.rank).toBe(25)
    expect(result.effectiveWeights).toEqual(OCCUPANCY_ONLY_WEIGHTS)
  })

  it('合成結果を 1〜maxRank にクランプする', () => {
    const high = blendRanksByStrategy({
      occupancyRank: 40,
      adrRank: 40,
      competitorRank: 40,
      weights: { weightOccupancy: 40, weightAdr: 40, weightCompetitor: 20 },
      maxRank: 10,
    })
    expect(high.rank).toBe(10)

    const low = blendRanksByStrategy({
      occupancyRank: 0,
      adrRank: 0,
      competitorRank: 0,
      weights: { weightOccupancy: 40, weightAdr: 40, weightCompetitor: 20 },
      maxRank: 40,
    })
    expect(low.rank).toBe(1)
  })
})

describe('実績ADRと比べるランクの料金（平均利用人数）', () => {
  const day = (n: number, soldRooms: number | null, guests: number | null) => ({ date: new Date(Date.UTC(2026, 11, n)), soldRooms, guests })
  const today = new Date(Date.UTC(2026, 11, 22))

  it('直近28日の人数÷室数。片方しか無い日と当日以降は使わない', () => {
    expect(computeGuestsPerRoom([day(1, 10, 20), day(2, 10, 30), day(3, null, 99), day(4, 10, null), day(22, 1, 9)], today)).toBe(2.5)
    expect(computeGuestsPerRoom([{ date: new Date(Date.UTC(2026, 0, 1)), soldRooms: 10, guests: 10 }], today)).toBeNull()
  })

  it('人数の間は直線で補い、料金の無い人数は登録のある最大の人数で止める', () => {
    const rank = { price1P: 20_000, price2P: 34_000, price3P: 44_000, price4P: null }
    expect([0.5, 1, 1.5, 2, 2.5, 3, 4].map((n) => roomPriceAt(rank, n))).toEqual([20_000, 20_000, 27_000, 34_000, 39_000, 44_000, 44_000])
    expect(roomPriceAt({ price1P: 20_000, price2P: 0 }, 2)).toBe(20_000)
  })

  it('人数で料金の変わる施設で、値上げの推奨が予測ADRの値下がりにならない', () => {
    // 80段階・2名の料金は1名の1.7倍。いま40番目の料金（2名 67,150円）で売っている
    const ranks = Array.from({ length: 80 }, (_, i) => ({ rank: i + 1, price1P: 20_000 + i * 500, price2P: (20_000 + i * 500) * 1.7 }))
    const basis = ranks.map((r) => ({ rank: r.rank, price: roomPriceAt(r, 2) }))
    expect(computePredictedAdr({ baseAdr: 67_150, recommendedRank: 40, ranks: basis })).toBe(67_150)
    expect(computePredictedAdr({ baseAdr: 67_150, recommendedRank: 56, ranks: basis })).toBeGreaterThan(67_150)
  })
})

describe('computePredictedAdr', () => {
  it('推奨ランクへの1名料金の変化率を実績ADRに掛ける', () => {
    // 実績ADR 30000 → 基準ランク3(30000)。推奨ランク4(40000)なら 4/3 倍
    expect(computePredictedAdr({ baseAdr: 30_000, recommendedRank: 4, ranks: RANKS })).toBe(40_000)
    // 実績ADR 33000（基準ランク3）→ 推奨ランク2 なら 2/3 倍
    expect(computePredictedAdr({ baseAdr: 33_000, recommendedRank: 2, ranks: RANKS })).toBe(22_000)
  })

  it('料金ランクが無ければ実績ADRをそのまま返す', () => {
    expect(computePredictedAdr({ baseAdr: 18_500.4, recommendedRank: 3, ranks: [] })).toBe(18_500)
  })

  it('ADR実績が無ければ null を返す', () => {
    expect(computePredictedAdr({ baseAdr: null, recommendedRank: 3, ranks: RANKS })).toBeNull()
  })
})

describe('resolvePriceBounds（期間・曜日ごとの価格の幅 — D-11）', () => {
  const d = (s: string) => new Date(`${s}T00:00:00.000Z`)
  const hotel = { minRank: 5, maxRank: 30 }
  const bounds = [
    // 12月の金・土は R20〜R38
    { startDate: d('2026-12-01'), endDate: d('2026-12-31'), weekdays: [5, 6], minRank: 20, maxRank: 38, createdAt: d('2026-10-01') },
    // 年末は下限だけ R30（後から登録）
    { startDate: d('2026-12-28'), endDate: d('2026-12-31'), weekdays: [], minRank: 30, maxRank: null, createdAt: d('2026-10-02') },
  ]

  it('当たる期間があればホテル全体より優先し、曜日も見る', () => {
    expect(resolvePriceBounds(bounds, d('2026-12-04'), hotel)).toEqual({
      minRank: 20,
      maxRank: 38,
      boundSource: { min: 'period', max: 'period' },
    })
    // 12/3 は木曜 → 期間外の扱い
    expect(resolvePriceBounds(bounds, d('2026-12-03'), hotel)).toMatchObject({ minRank: 5, maxRank: 30 })
  })

  it('重なった期間は後から登録したものを優先し、値の無い側は次に新しいもの・ホテル全体で埋める', () => {
    // 12/29 は火曜 → 年末の期間だけ: 下限 R30（期間）、上限 R30（ホテル全体）
    expect(resolvePriceBounds(bounds, d('2026-12-29'), hotel)).toEqual({
      minRank: 30,
      maxRank: 30,
      boundSource: { min: 'period', max: 'hotel' },
    })
    // 12/31 は木曜、12/28 は月曜。12/26（土）は金土の期間だけ
    expect(resolvePriceBounds(bounds, d('2026-12-26'), hotel).minRank).toBe(20)
  })

  it('期間の下限がホテル全体の上限を超えたら、上限を期間の下限に合わせる', () => {
    const r = resolvePriceBounds([bounds[1]], d('2026-12-29'), { minRank: null, maxRank: 25 })
    expect(r).toMatchObject({ minRank: 30, maxRank: 30 })
  })

  it('期間で決めた下限・上限で止めたことが推奨理由に残る', () => {
    const guarded = applyRankGuardrails({
      rank: 10,
      previousRank: null,
      guardrails: { maxDailyRankChange: null, hysteresisRanks: 0, ...resolvePriceBounds(bounds, d('2026-12-04'), hotel) },
      maxRank: 40,
    })
    expect(guarded).toEqual({ rank: 20, applied: [{ key: 'periodMinRank', from: 10, to: 20 }] })
  })
})
