import { describe, it, expect, vi, beforeEach } from "vitest"
import { fireEvent, render, screen } from "@testing-library/react"
import { RankDraftProvider, useRankDrafts } from "./rank-draft-provider"
const auth = vi.hoisted(() => ({ user: { id: "user-a" } as { id: string } | null }))
vi.mock("@/components/auth-provider", () => ({ useAuth: () => auth }))
function Editor({ month = 12, hotel = "a" }: { month?: number; hotel?: string }) {
  const [drafts, setDrafts] = useRankDrafts(hotel, 2030, month)
  return <><output aria-label="changes">{Object.keys(drafts).length}</output><button onClick={() => setDrafts({ one: { date: "2030-12-02", roomTypeId: "room", rank: 1 } })}>edit</button><button onClick={() => setDrafts({})}>clear</button></>
}
beforeEach(() => { auth.user = { id: "user-a" } })
describe("unapproved rank edits", () => {
  it("survive changing page/month and are separate for another hotel", () => {
    const { rerender } = render(<RankDraftProvider><Editor /></RankDraftProvider>)
    fireEvent.click(screen.getByText("edit"))
    rerender(<RankDraftProvider><p>another page</p></RankDraftProvider>)
    rerender(<RankDraftProvider><Editor month={11} /></RankDraftProvider>)
    expect(screen.getByLabelText("changes")).toHaveTextContent("0")
    rerender(<RankDraftProvider><Editor hotel="b" /></RankDraftProvider>)
    expect(screen.getByLabelText("changes")).toHaveTextContent("0")
    rerender(<RankDraftProvider><Editor /></RankDraftProvider>)
    expect(screen.getByLabelText("changes")).toHaveTextContent("1")
  })
  it("clears on logout and never restores edits into another user's session", () => {
    const { rerender } = render(<RankDraftProvider><Editor /></RankDraftProvider>)
    fireEvent.click(screen.getByText("edit"))
    auth.user = null; rerender(<RankDraftProvider><Editor /></RankDraftProvider>)
    auth.user = { id: "user-b" }; rerender(<RankDraftProvider><Editor /></RankDraftProvider>)
    expect(screen.getByLabelText("changes")).toHaveTextContent("0")
    auth.user = { id: "user-a" }; rerender(<RankDraftProvider><Editor /></RankDraftProvider>)
    expect(screen.getByLabelText("changes")).toHaveTextContent("0")
  })
  it("warns on page close only while edits remain, including edits on another page", () => {
    const { rerender } = render(<RankDraftProvider><Editor /></RankDraftProvider>)
    fireEvent.click(screen.getByText("edit"))
    rerender(<RankDraftProvider><p>another page</p></RankDraftProvider>)
    const leaving = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)
    rerender(<RankDraftProvider><Editor /></RankDraftProvider>); fireEvent.click(screen.getByText("clear"))
    const clean = new Event("beforeunload", { cancelable: true }); window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)
  })
})
