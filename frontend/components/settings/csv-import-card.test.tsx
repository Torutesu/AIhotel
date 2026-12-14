import { act, fireEvent, render, screen, waitFor } from "@testing-library/react"
import { beforeEach, describe, expect, it, vi } from "vitest"

import { CsvImportCard, type ImportSummary } from "@/components/settings/csv-import-card"

const mocks = vi.hoisted(() => ({ hotelId: "hotel-a" }))

vi.mock("@/components/auth-provider", () => ({
  useAuth: () => ({ hotelId: mocks.hotelId, user: { role: "MANAGER" } }),
}))

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }))

const summary: ImportSummary = {
  total: 1,
  created: 1,
  updated: 0,
  startDate: "2026-09-01",
  endDate: "2026-09-01",
}

type Row = { value: string | undefined }
type Submit = (hotelId: string, rows: Row[], dryRun: boolean) => Promise<ImportSummary>

function cardProps(submit: Submit) {
  return {
    title: "テスト取り込み",
    description: "テスト用",
    templateFileName: "template.csv",
    template: "値\n1\n",
    maxRows: 10,
    parse: (text: string) => ({ rows: [{ value: text.trim().split("\n").at(-1) }], errors: [] }),
    submit,
  }
}

function renderCard(submit: Submit) {
  return render(<CsvImportCard {...cardProps(submit)} />)
}

function selectFile() {
  const file = new File(["値\n1\n"], "test.csv", { type: "text/csv" })
  fireEvent.change(screen.getByLabelText("テスト取り込みの CSV ファイル"), { target: { files: [file] } })
}

describe("CsvImportCard", () => {
  beforeEach(() => {
    mocks.hotelId = "hotel-a"
  })

  it("ホテルを切り替えたら確認済みの内容を残さない", async () => {
    const submit = vi.fn<Submit>().mockResolvedValue(summary)
    const view = renderCard(submit)
    selectFile()

    expect(await screen.findByText(/test\.csv/)).toBeTruthy()
    expect(screen.getByRole("button", { name: /取り込む/ })).toBeTruthy()

    mocks.hotelId = "hotel-b"
    view.rerender(<CsvImportCard {...cardProps(submit)} />)

    await waitFor(() => expect(screen.queryByText(/test\.csv/)).toBeNull())
    expect(screen.queryByRole("button", { name: /取り込む/ })).toBeNull()
  })

  it("切替前に送った dryRun の回答が遅れて返ってきても前ホテルの確認内容を出さない", async () => {
    let resolveSubmit: (value: ImportSummary) => void = () => undefined
    const submit = vi.fn<Submit>().mockImplementation(
      () => new Promise<ImportSummary>((resolve) => {
        resolveSubmit = resolve
      })
    )
    const view = renderCard(submit)
    selectFile()
    await waitFor(() => expect(submit).toHaveBeenCalled())

    mocks.hotelId = "hotel-b"
    view.rerender(<CsvImportCard {...cardProps(submit)} />)
    await act(async () => {
      resolveSubmit(summary)
      await Promise.resolve()
    })

    expect(screen.queryByText(/test\.csv/)).toBeNull()
    expect(screen.queryByRole("button", { name: /取り込む/ })).toBeNull()
  })

  it("取り込みの完了が切替後に返ってきても新しいホテルの確認内容を消さない", async () => {
    let resolveImport: (value: ImportSummary) => void = () => undefined
    const submit = vi.fn<Submit>().mockImplementation((_hotelId, _rows, dryRun) => {
      if (dryRun) return Promise.resolve(summary)
      return new Promise<ImportSummary>((resolve) => {
        resolveImport = resolve
      })
    })
    const view = renderCard(submit)
    selectFile()
    expect(await screen.findByText(/test\.csv/)).toBeTruthy()

    fireEvent.click(screen.getByRole("button", { name: /取り込む/ }))
    await waitFor(() => expect(submit).toHaveBeenCalledWith("hotel-a", expect.anything(), false))

    mocks.hotelId = "hotel-b"
    view.rerender(<CsvImportCard {...cardProps(submit)} />)
    selectFile()
    expect(await screen.findByText(/test\.csv/)).toBeTruthy()

    await act(async () => {
      resolveImport(summary)
      await Promise.resolve()
    })

    expect(screen.getByText(/test\.csv/)).toBeTruthy()
    expect(screen.getByRole("button", { name: /取り込む/ })).toBeTruthy()
  })

})
