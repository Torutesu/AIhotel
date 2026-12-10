// イベントの影響（需要予測の補正と、日の背景 — D-13 で ruleBasedForecaster.ts から分けた）。

// イベント影響度（pt = 稼働率への加算幅。0.15 = 15pt）
const EVENT_IMPACT_PT: Record<string, number> = {
  high: 0.15,
  medium: 0.08,
  low: 0.03,
}

export interface EventImpactRecord {
  startDate: Date
  endDate: Date
  expectedImpact?: string | null
  /** 特殊日（台風・災害・休館など）。実績の基準から外す日で、需要を押し上げるイベントではないので加算しない */
  excludeFromHistory?: boolean | null
  /** 種類。weather（台風・大雨など）は需要を下げる向きなので、押し上げの補正に入れない */
  type?: string | null
}

/** 同じ日のイベントの補正の上限（重なっても稼働率に +20pt まで） */
export const EVENT_IMPACT_CAP = 0.2

/**
 * 期間内イベントの影響度（expectedImpact: high=+15pt / medium=+8pt / low=+3pt）。
 * 同じ日に重なったときは、一番大きいものを全部、残りは半分ずつ足し、EVENT_IMPACT_CAP までにする
 * （外部要因エージェントが同じイベントを別の名前で二重に登録しても、予測が張り付かないように）。
 * 特殊日（excludeFromHistory）・天気（type = weather — 台風など）は足さない
 */
export function computeEventImpact(events: EventImpactRecord[], targetDate: Date): number {
  const pts: number[] = []
  for (const e of events) {
    if (e.excludeFromHistory || e.type === 'weather') continue
    if (targetDate >= e.startDate && targetDate <= e.endDate) {
      const pt = EVENT_IMPACT_PT[(e.expectedImpact ?? '').toLowerCase()] ?? 0
      if (pt > 0) pts.push(pt)
    }
  }
  if (pts.length === 0) return 0
  pts.sort((a, b) => b - a)
  const total = pts[0] + pts.slice(1).reduce((sum, pt) => sum + pt / 2, 0)
  return Math.round(Math.min(EVENT_IMPACT_CAP, total) * 1000) / 1000
}

// 市場の動き（D-13。外部要因エージェントが集めたインバウンド・アクセス・季節の見通しなど、期間で効くもの）。
// 先方の判断（2026-11-12）で推奨ランクにも効かせる。1件あたり high 5pt・medium 3pt・low 1pt を上がる・下がるの向きで足し、
// 合計は ±MARKET_IMPACT_CAP までにする（エージェントの見立てで推奨が大きく振れないように）。月別需要指数と同じ大きさ
export const MARKET_SIGNAL_PT: Record<string, number> = { high: 0.05, medium: 0.03, low: 0.01 }
const MARKET_SIGN: Record<string, number> = { up: 1, down: -1, neutral: 0 }
export const MARKET_IMPACT_CAP = 0.06

export interface MarketSignalRecord {
  periodStart: Date
  periodEnd: Date
  direction: string
  magnitude: string
}

export function computeMarketImpact(signals: MarketSignalRecord[], targetDate: Date): { impact: number; count: number } {
  let impact = 0
  let count = 0
  for (const s of signals) {
    if (targetDate < s.periodStart || targetDate > s.periodEnd) continue
    const pt = (MARKET_SIGNAL_PT[s.magnitude] ?? 0) * (MARKET_SIGN[s.direction] ?? 0)
    if (pt !== 0) count++
    impact += pt
  }
  return { impact: Math.round(Math.max(-MARKET_IMPACT_CAP, Math.min(MARKET_IMPACT_CAP, impact)) * 1000) / 1000, count }
}
