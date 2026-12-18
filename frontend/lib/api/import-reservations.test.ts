import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import { ApiClientError, api } from "./index"
import type { ReservationImportResult, ReservationImportRow } from "./externalSignals"

function ok(data: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers(),
    json: async () => ({ success: true, data }),
  } as Response
}

function fail(status: number, error: string, errors: Array<{ field: string; message: string }> = []): Response {
  return {
    ok: false,
    status,
    headers: new Headers(),
    json: async () => ({ success: false, error, errors }),
  } as Response
}

const RESULT: ReservationImportResult = {
  dryRun: true,
  total: 10,
  created: 8,
  updated: 2,
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  reservations: 2,
  outOfRange: 0,
}

function row(index: number, long = false): ReservationImportRow {
  return {
    bookedDate: "2026-10-01",
    checkInDate: "2026-11-10",
    nights: 1,
    rooms: 1,
    reservationCode: long ? `R${index}-${"x".repeat(90)}` : `R${index}`,
    channel: long ? "あ".repeat(100) : "自社サイト",
    groupCode: long ? "g".repeat(100) : undefined,
    roomTypeCode: long ? "r".repeat(50) : undefined,
    groupType: long ? "t".repeat(50) : undefined,
    market: long ? "m".repeat(50) : undefined,
    source: long ? "s".repeat(50) : undefined,
    region: long ? "r".repeat(50) : undefined,
  }
}

describe("importReservations の分割送信", () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    fetchMock = vi.fn()
    vi.stubGlobal("fetch", fetchMock)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("小さい本文は従来どおり1回で送る", async () => {
    fetchMock.mockResolvedValue(ok(RESULT))

    await expect(
      api.importReservations("hotel-1", "2026-11-01", "2026-11-30", [row(1), row(2)], true)
    ).resolves.toEqual(RESULT)

    expect(fetchMock).toHaveBeenCalledTimes(1)
    const body = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as Record<string, unknown>
    expect(body.batch).toBeUndefined()
    expect(body.rows).toHaveLength(2)
  })

  it("大きい本文は batch つきで分け、各本文を1MB未満にする", async () => {
    const rows = Array.from({ length: 1500 }, (_, i) => row(i, true))
    const calls: Array<Record<string, unknown> & { rows: unknown[]; batch?: { id: string; chunkIndex: number; chunkCount: number; stayFrom: string; stayTo: string } }> = []
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as (typeof calls)[number]
      calls.push(body)
      if (body.batch && body.batch.chunkIndex < body.batch.chunkCount - 1) {
        return ok({ batch: body.batch, receivedChunks: body.batch.chunkIndex + 1 }, 202)
      }
      return ok(RESULT)
    })

    await expect(api.importReservations("hotel-1", "2026-11-01", "2026-11-30", rows, true)).resolves.toEqual(RESULT)

    expect(calls.length).toBeGreaterThan(1)
    expect(calls.length).toBeLessThanOrEqual(32)
    expect(calls.map((c) => c.batch?.chunkIndex)).toEqual(calls.map((_, i) => i))
    expect(new Set(calls.map((c) => c.batch?.id)).size).toBe(1)
    expect(calls.every((c) => c.batch?.chunkCount === calls.length)).toBe(true)
    expect(calls.every((c) => c.batch?.stayFrom === "2026-11-01" && c.batch?.stayTo === "2026-11-30")).toBe(true)
    expect(calls.reduce((sum, c) => sum + c.rows.length, 0)).toBe(rows.length)
    for (const c of calls) {
      expect(new TextEncoder().encode(JSON.stringify(c)).length).toBeLessThan(1024 * 1024)
    }
  })

  it("10,000行を超える小さい行も、1回の上限を超えないよう分ける", async () => {
    const rows = Array.from({ length: 10_001 }, () => ({
      bookedDate: "2026-10-01",
      checkInDate: "2026-11-10",
      nights: 1,
      rooms: 1,
    }))
    const calls: Array<{ rows: unknown[]; batch?: { chunkIndex: number; chunkCount: number } }> = []
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as (typeof calls)[number]
      calls.push(body)
      if (body.batch && body.batch.chunkIndex < body.batch.chunkCount - 1) {
        return ok({ batch: body.batch, receivedChunks: body.batch.chunkIndex + 1 }, 202)
      }
      return ok(RESULT)
    })

    await expect(api.importReservations("hotel-1", "2026-11-01", "2026-11-30", rows, true)).resolves.toEqual(RESULT)

    expect(calls.length).toBe(2)
    expect(calls[0].rows).toHaveLength(10_000)
    expect(calls[1].rows).toHaveLength(1)
  })

  it("項目の多い行は1MBに近い chunk に詰め、32回以内に収める", async () => {
    const rows = Array.from({ length: 21_000 }, (_, i) => row(i, true))
    const calls: Array<{ rows: unknown[]; batch?: { chunkIndex: number; chunkCount: number } }> = []
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as (typeof calls)[number]
      calls.push(body)
      if (body.batch && body.batch.chunkIndex < body.batch.chunkCount - 1) {
        return ok({ batch: body.batch, receivedChunks: body.batch.chunkIndex + 1 }, 202)
      }
      return ok(RESULT)
    })

    await expect(api.importReservations("hotel-1", "2026-11-01", "2026-11-30", rows, true)).resolves.toEqual(RESULT)

    expect(calls.length).toBeLessThanOrEqual(32)
    expect(calls.reduce((sum, c) => sum + c.rows.length, 0)).toBe(rows.length)
    for (const c of calls) {
      expect(new TextEncoder().encode(JSON.stringify(c)).length).toBeLessThan(1024 * 1024)
    }
  })

  it("後ろの chunk の行エラーはCSV全体の行番号に直す", async () => {
    const rows = Array.from({ length: 1500 }, (_, i) => row(i, true))
    let firstChunkRows = 0
    fetchMock.mockImplementation(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { rows: unknown[]; batch?: { chunkIndex: number; chunkCount: number } }
      if (body.batch?.chunkIndex === 0) {
        firstChunkRows = body.rows.length
        return ok({ batch: body.batch, receivedChunks: 1 }, 202)
      }
      return fail(400, "入力エラー", [{ field: "rows.3.channel", message: "チャネルは100文字以内で入力してください" }])
    })

    const error = await api.importReservations("hotel-1", "2026-11-01", "2026-11-30", rows, true).catch((e) => e)

    expect(error).toBeInstanceOf(ApiClientError)
    expect(firstChunkRows).toBeGreaterThan(0)
    expect((error as ApiClientError).fieldErrors[0]).toEqual({
      field: `rows.${firstChunkRows + 3}.channel`,
      message: "チャネルは100文字以内で入力してください",
    })
  })
})
