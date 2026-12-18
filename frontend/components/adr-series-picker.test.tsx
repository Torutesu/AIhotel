import { useState } from "react"
import { fireEvent, render, screen } from "@testing-library/react"
import { expect, it } from "vitest"
import { AdrSeriesPicker, type AdrSeries } from "./adr-series-picker"

function Example() {
  const [value, set] = useState<AdrSeries>("all")
  return <AdrSeriesPicker value={value} onChange={set} available={{ adr: true, individualAdr: true, groupAdr: false }} />
}

it("ADRを切り替え、未取得の区分を選んだ時だけ理由を表示する", () => {
  render(<Example />)
  for (const name of ["トータルADR", "個人ADR", "団体ADR", "すべて"]) {
    fireEvent.click(screen.getByRole("button", { name }))
    expect(screen.getByRole("button", { pressed: true })).toHaveTextContent(name)
    expect(Boolean(screen.queryByRole("status"))).toBe(name === "団体ADR")
  }
})
