import { it, expect, vi } from "vitest"
import { render, screen, within, fireEvent, waitFor } from "@testing-library/react"
import { CompetitorSection } from "./competitor-section"

const update = vi.hoisted(() => vi.fn().mockResolvedValue({ isActive: true }))
vi.mock("@/components/auth-provider", () => ({
  useAuth: () => ({ hotelId: "hotel-a", user: { role: "ADMIN" } }),
}))
vi.mock("@/lib/api", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/lib/api")>(),
  api: { updateCompetitor: update, competitorSettings: async () => [
    { id: "live", name: "収集中のホテル", isActive: true },
    ...Array.from({ length: 5 }, (_, i) => ({ hotelId: "hotel-a", id: String(i), name: "候補" + i, isActive: false })),
  ] },
}))

it("停止中の競合は確認後に再開でき、削除とは独立する", async () => {
  render(<CompetitorSection />)
  const paused = within(await screen.findByRole("region", { name: "収集停止中の競合ホテル" }))
  expect(paused.getAllByText("収集停止中")).toHaveLength(5)
  expect(paused.getByLabelText("競合ホテル 候補0 を削除")).toBeTruthy()
  fireEvent.click(paused.getByLabelText("候補0 の収集を再開"))
  expect(update).not.toHaveBeenCalled()
  fireEvent.click(await screen.findByText("再開する"))
  await waitFor(() => expect(update).toHaveBeenCalledWith("0", "hotel-a", { collectionPaused: false }))
  expect(paused.queryByText("収集中のホテル")).toBeNull()
  expect(screen.getByLabelText("競合ホテル 収集中のホテル を編集")).toBeTruthy()
})
