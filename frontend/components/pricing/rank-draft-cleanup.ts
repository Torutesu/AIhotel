import type { ApprovedRank, RankChange } from "@shared/types"

/** Drafts that cannot be submitted or no longer represent a pending change. */
export function unusableRankDraftKeys(
  drafts: Record<string, RankChange>,
  saved: Map<string, ApprovedRank>,
  today: string,
  roomTypeIds: string[],
  ranks: number[],
): string[] {
  return Object.keys(drafts).filter(key => {
    const draft = drafts[key]
    const approvedRank = saved.get(key)?.rank
    return (!draft.keep && approvedRank === draft.rank)
      || draft.date < today
      || !roomTypeIds.includes(draft.roomTypeId)
      || (!ranks.includes(draft.rank) && !(draft.keep && approvedRank === draft.rank))
  })
}
