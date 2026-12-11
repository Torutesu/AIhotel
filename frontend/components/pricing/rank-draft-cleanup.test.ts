import { describe, expect, it } from "vitest"
import type { ApprovedRank } from "@shared/types"
import { unusableRankDraftKeys } from "./rank-draft-cleanup"

const base = { date: "2030-02-02", roomTypeId: "room-a", rank: 1 }
const approved: ApprovedRank = { ...base, label: "R1", approvedBy: "admin", approvedAt: "2030-01-01T00:00:00.000Z" }

describe("unusableRankDraftKeys", () => {
  it("keeps editable drafts and removes approved, past, inactive-room, and inactive-rank drafts", () => {
    const drafts = {
      editable: base,
      approved: { ...base, date: "2030-02-03" },
      past: { ...base, date: "2030-01-01" },
      removedRoom: { ...base, roomTypeId: "removed" },
      removedRank: { ...base, rank: 3 },
    }
    const saved = new Map([["approved", { ...approved, date: "2030-02-03" }]])
    expect(unusableRankDraftKeys(drafts, saved, "2030-01-15", ["room-a"], [1, 2])).toEqual(["approved", "past", "removedRoom", "removedRank"])
  })

  it("keeps an explicit KEEP draft when its approved rank is inactive", () => {
    const drafts = { keep: { ...base, rank: 3, keep: true } }
    const saved = new Map([["keep", { ...approved, rank: 3 }]])
    expect(unusableRankDraftKeys(drafts, saved, "2030-01-15", ["room-a"], [1, 2])).toEqual([])
  })
})
