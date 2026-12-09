import type { RankChange, RankApprovalState } from '../types/index.js'
export function rankCellKey(change: Pick<RankChange, 'date' | 'roomTypeId'>) { return `${change.date}|${change.roomTypeId}` }
export function rankChangesError(changes: RankChange[], year: number, month: number, today: string, roomTypeIds: string[], ranks: number[]): string | null {
  if (!changes.length || changes.length > 1000) return '変更は1〜1000件で指定してください'
  const prefix = `${year}-${String(month).padStart(2, '0')}-`
  const seen = new Set<string>()
  for (const c of changes) {
    const date = new Date(`${c.date}T00:00:00Z`)
    if (!/^\d{4}-\d{2}-\d{2}$/.test(c.date) || !Number.isFinite(date.getTime()) || date.toISOString().slice(0,10) !== c.date || !c.date.startsWith(prefix)) return '対象月の日付を指定してください'
    if (c.date < today) return '過去日の料金ランクは承認できません'
    if (!roomTypeIds.includes(c.roomTypeId)) return 'このホテルの有効な部屋タイプを指定してください'
    if (!ranks.includes(c.rank)) return '有効な料金ランクを指定してください'
    const key = rankCellKey(c)
    if (seen.has(key)) return '同じ日付・部屋タイプが重複しています'
    seen.add(key)
  }
  return null
}
export function keepRankError(state: RankApprovalState, changes: RankChange[]): string | null {
  return changes.some(c => c.keep && state.entries.find(e => rankCellKey(e) === rankCellKey(c))?.rank !== c.rank) ? "KEEPは承認済みランクと同じ値を指定してください" : null
}
export function applyRankApproval(state: RankApprovalState, changes: RankChange[], labels: Record<number, string>, actor: string, at: string): RankApprovalState {
  const entries = new Map(state.entries.map(e => [rankCellKey(e), e]))
  for (const change of changes) {
    const previousRank = entries.get(rankCellKey(change))?.rank
    const decision = previousRank == null ? 'SET' : change.rank === previousRank ? 'KEEP' : change.rank > previousRank ? 'UP' : 'DOWN'
    entries.set(rankCellKey(change), { ...change, previousRank, decision, label: labels[change.rank], approvedBy: actor, approvedAt: at })
  }
  return { ...state, version: state.version + 1, entries: [...entries.values()].sort((a,b) => rankCellKey(a).localeCompare(rankCellKey(b))) }
}

/** JST の前日終了時点。ドラフトは含めず、履歴なしを空の承認状態と混同しない。 */
export function withPreviousDayRanks(state: RankApprovalState, history: Array<{ at: string; before?: RankApprovalState; after: RankApprovalState }>, now = new Date()): RankApprovalState {
  const today = new Date(now.getTime() + 9 * 3600000).toISOString().slice(0, 10)
  const boundary = new Date(`${today}T00:00:00+09:00`).getTime()
  const date = new Date(boundary - 1 + 9 * 3600000).toISOString().slice(0, 10)
  const valid = history.filter(h => h.after.hotelId === state.hotelId && h.after.year === state.year && h.after.month === state.month)
    .sort((a, b) => a.after.version - b.after.version)
  const prior = [...valid].reverse().find(h => Date.parse(h.at) < boundary)
  const firstToday = valid.find(h => Date.parse(h.at) >= boundary)
  const entries = prior?.after.entries ?? firstToday?.before?.entries ??
    (state.entries.every(e => Date.parse(e.approvedAt) < boundary) ? state.entries : null)
  return { ...state, previousDay: { date, entries } }
}
