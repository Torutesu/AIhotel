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
export function applyRankApproval(state: RankApprovalState, changes: RankChange[], labels: Record<number, string>, actor: string, at: string): RankApprovalState {
  const entries = new Map(state.entries.map(e => [rankCellKey(e), e]))
  for (const change of changes) entries.set(rankCellKey(change), { ...change, label: labels[change.rank], approvedBy: actor, approvedAt: at })
  return { ...state, version: state.version + 1, entries: [...entries.values()].sort((a,b) => rankCellKey(a).localeCompare(rankCellKey(b))) }
}
