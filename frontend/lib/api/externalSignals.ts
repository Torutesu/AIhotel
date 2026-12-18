// 立ち上げ・外部要因・日別予算の API（D-13）。index.ts の api オブジェクトに展開されるので、画面からは api.xxx で呼ぶ。
// 読み取りの API はデモモード（バックエンド未接続）でサンプル（demo-external-signals.ts）に切り替わる。
// 保存・取り込み・立ち上げは他の取り込みと同じく実 API だけ（デモ表示中は「保存できません」の案内になる）。

import { ApiClientError, rawRequest, withDemoFallback } from "./client"
import {
  mockDailyBudgets,
  mockDemandIndex,
  mockExternalFactors,
  mockExternalSignalsStatus,
  mockForecastReadiness,
} from "./demo-external-signals"

export type ReadinessMode = "coldStart" | "learning" | "full"

/** 予測の準備状況。GET /hotels/:id/forecast-readiness */
export interface ForecastReadiness {
  hotelId: string
  mode: ReadinessMode
  summary: string
  historyDays: number
  openedOn: string | null
  capabilities: Array<{ key: string; label: string; status: "active" | "limited" | "inactive"; detail: string }>
}

/** 月別需要指数（100 = 直近1年の平均稼働）。GET /external-signals/demand-index */
export interface DemandIndex {
  months: Array<{
    year: number
    month: number
    index: number
    components: { seasonal: number | null; events: number; market: number }
    seasons: string[]
    events: Array<{ name: string; startDate: string; endDate: string; expectedImpact: string | null; source: string }>
    signals: Array<{ kind: string; title: string; direction: string; magnitude: string }>
  }>
  basis: string
}

/** 外部要因の取得状況。GET /external-signals/status */
export interface ExternalSignalsStatus {
  weather: { areaCode: string; reportedAt: string; daysAhead: number } | null
  holidays: { knownThrough: number }
  agent: {
    enabled: boolean
    intervalDays: number
    upcomingAgentEvents: number
    activeSignals: number
    recentRuns: Array<{
      startedAt: string
      finishedAt: string | null
      status: string
      model: string
      webSearches: number
      eventsSaved: number
      openingsSaved: number
      signalsSaved: number
      errorMessage: string | null
    }>
  }
}

/** 要因カードの1行（GET /external-signals/factors） */
export interface ExternalFactor {
  name: string
  /** positive = 需要に追い風、warning = 向かい風、normal = 中立 */
  status: "positive" | "warning" | "normal"
  trend: "up" | "down" | "neutral"
  note: string
  kpis: Array<{ label: string; value: string; hint?: string }>
  /** agent = 外部要因エージェント、jma = 気象庁 */
  source: "agent" | "jma"
  sourceUrl: string | null
}

/** 外部需要動向の要因（気候・インバウンド・アクセス）と週別の見通し */
export interface ExternalFactors {
  categories: Record<"climate" | "inbound" | "access", ExternalFactor[]>
  /** 今週から8週間。値は稼働率（%）。推奨がまだ無い週は null */
  weekly: Array<{
    weekStart: string
    label: string | null
    total: number | null
    base: number | null
    event: number | null
    market: number | null
    events: string[]
  }>
  /** 天気の出典（天気の行があるときだけ） */
  weatherAttribution: string | null
  hasAgentSignals: boolean
}

export interface DailyBudgetRow {
  date: string
  budgetRooms: number | null
  budgetRevenue: number | null
}

export interface ProvisionTenantRequest {
  tenant: { name: string; code: string }
  admin: { email: string; name: string }
  hotel: {
    name: string
    totalRooms: number
    address?: string
    hotelType?: "FULL_SERVICE" | "LIMITED_SERVICE" | "RESORT" | "RYOKAN" | null
    prefectureCode?: string | null
    municipalityCode?: string | null
    marketArea?: string | null
    weekendDays?: number[]
    saleOpenDaysBefore?: number | null
    weatherAreaCode?: string | null
    openedOn?: string | null
  }
}

export interface ProvisionTenantResult {
  tenant: { id: string; name: string; code: string }
  hotel: { id: string; name: string }
  admin: { id: string; email: string; name: string }
  emailSent: boolean
  /** メールで送れなかったときだけ1回返す */
  temporaryPassword: string | null
}

/** 予約明細の1行。任意の列は分析タブの集計にも使う */
export interface ReservationImportRow {
  bookedDate: string
  checkInDate: string
  nights: number
  rooms: number
  cancelledDate?: string | null
  reservationCode?: string | null
  guests?: number | null
  revenue?: number | null
  channel?: string | null
  roomTypeCode?: string | null
  segment?: "INDIVIDUAL" | "GROUP"
  groupType?: string | null
  groupCode?: string | null
  usage?: "SALE" | "COMP" | "HOUSE_USE"
  noShow?: boolean
  market?: string | null
  source?: string | null
  region?: string | null
}

export interface ReservationImportResult {
  dryRun: boolean
  total: number
  created: number
  updated: number
  startDate: string
  endDate: string
  reservations: number
  outOfRange: number
}

type ReservationImportPending = {
  batch: { id: string; chunkIndex: number; chunkCount: number }
  receivedChunks: number
}

// backend の通常の JSON 上限は 1MB。手動CSVでも上限に当たらないよう、大きい予約明細だけは
// batch つきの複数回に分け、サーバーで全部そろってから1回の論理取り込みにする（P0-5）
const RESERVATION_IMPORT_DIRECT_MAX_BYTES = 900_000
const RESERVATION_IMPORT_CHUNK_ROWS_MAX_BYTES = 900_000
const RESERVATION_IMPORT_REQUEST_MAX_ROWS = 10_000
const RESERVATION_IMPORT_MAX_CHUNKS = 32
const textEncoder = new TextEncoder()
const utf8Length = (value: string) => textEncoder.encode(value).length
const jsonBytes = (value: unknown) => utf8Length(JSON.stringify(value))

function chunkReservationImportRows(rows: ReservationImportRow[]): ReservationImportRow[][] {
  const chunks: ReservationImportRow[][] = []
  let current: ReservationImportRow[] = []
  // 行そのものの JSON 長に配列のカンマ分を足す。余分に1バイト見積もる
  let currentBytes = 2
  for (const row of rows) {
    const rowBytes = jsonBytes(row) + 1
    if (current.length > 0 && (current.length >= RESERVATION_IMPORT_REQUEST_MAX_ROWS || currentBytes + rowBytes > RESERVATION_IMPORT_CHUNK_ROWS_MAX_BYTES)) {
      chunks.push(current)
      current = []
      currentBytes = 2
    }
    current.push(row)
    currentBytes += rowBytes
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

function reservationImportBatchId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID()
  return `manual-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`
}

function isReservationImportPending(value: ReservationImportResult | ReservationImportPending): value is ReservationImportPending {
  return typeof (value as ReservationImportPending).receivedChunks === "number"
}

/** chunk 内の rows.N を、CSV全体での行番号に直す（CSV取り込みカードが全体の行番号で表示するため） */
function withReservationImportRowOffset(error: unknown, rowOffset: number): unknown {
  if (!(error instanceof ApiClientError) || rowOffset === 0) return error
  return new ApiClientError(
    error.status,
    error.message,
    error.isBackendUnreachable,
    error.fieldErrors.map((fieldError) => ({
      ...fieldError,
      field: fieldError.field.replace(/^rows\.(\d+)/, (_match, index) => `rows.${Number(index) + rowOffset}`),
    })),
  )
}

export const externalSignalsEndpoints = {
  forecastReadiness(hotelId: string): Promise<ForecastReadiness> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/hotels/${hotelId}/forecast-readiness`),
      () => mockForecastReadiness(hotelId),
    )
  },

  demandIndex(hotelId: string, months = 6): Promise<DemandIndex> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/external-signals/demand-index?hotelId=${encodeURIComponent(hotelId)}&months=${months}`),
      () => mockDemandIndex(months),
    )
  },

  externalSignalsStatus(hotelId: string): Promise<ExternalSignalsStatus> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/external-signals/status?hotelId=${encodeURIComponent(hotelId)}`),
      () => mockExternalSignalsStatus(),
    )
  },

  externalFactors(hotelId: string): Promise<ExternalFactors> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/external-signals/factors?hotelId=${encodeURIComponent(hotelId)}`),
      () => mockExternalFactors(),
    )
  },

  dailyBudgets(hotelId: string, year: number, month: number): Promise<DailyBudgetRow[]> {
    return withDemoFallback(
      () => rawRequest(`/api/v1/settings/daily-budgets?hotelId=${encodeURIComponent(hotelId)}&year=${year}&month=${month}`),
      () => mockDailyBudgets(),
    )
  },

  /** 日別の予算の登録。室数・売上の両方を null にした日は登録を消す（MANAGER 以上） */
  saveDailyBudgets(hotelId: string, days: DailyBudgetRow[]): Promise<{ saved: number; cleared: number }> {
    return rawRequest("/api/v1/settings/daily-budgets", { method: "PUT", body: JSON.stringify({ hotelId, days }) })
  },

  /** 過去の予約積上の一括取り込み（MANAGER 以上、1回5,000行まで）。行は残日数か取得日のどちらか */
  importBookingCurve(
    hotelId: string,
    rows: Array<{ stayDate: string; daysBefore?: number | null; capturedDate?: string | null; roomsBooked: number }>,
    dryRun: boolean,
  ): Promise<{ dryRun: boolean; total: number; created: number; updated: number; startDate: string; endDate: string }> {
    return rawRequest("/api/v1/imports/booking-curve", { method: "POST", body: JSON.stringify({ hotelId, rows, dryRun }) })
  },

  /**
   * 予約明細から過去の予約の推移を作って取り込む（推奨の方法 — MANAGER 以上。分割を含め1回の論理取り込みは70,000行まで）。
   * stayFrom〜stayTo（62日以内。画面は1か月ずつ）の泊にかかる予約をすべて含めて送る。
   * 本文が大きいときは batch つきで分ける。サーバーは全部そろってから1回の論理取り込みとして確定する。
   * reservations は保存した明細（範囲の泊にかかるもの）の件数、outOfRange は範囲のどの泊にもかからず保存しなかった件数
   */
  async importReservations(
    hotelId: string,
    stayFrom: string,
    stayTo: string,
    rows: ReservationImportRow[],
    dryRun: boolean,
  ): Promise<ReservationImportResult> {
    const body = { hotelId, stayFrom, stayTo, rows, dryRun }
    if (rows.length <= RESERVATION_IMPORT_REQUEST_MAX_ROWS && jsonBytes(body) <= RESERVATION_IMPORT_DIRECT_MAX_BYTES) {
      return rawRequest("/api/v1/imports/reservations", {
        method: "POST",
        body: JSON.stringify(body),
      })
    }

    const chunks = chunkReservationImportRows(rows)
    if (chunks.length > RESERVATION_IMPORT_MAX_CHUNKS) {
      throw new ApiClientError(400, `予約明細が大きすぎます（${RESERVATION_IMPORT_MAX_CHUNKS}回の分割に収まりません）。任意の列を減らしてください`)
    }
    const batch = { id: reservationImportBatchId(), chunkCount: chunks.length, stayFrom, stayTo }
    let rowOffset = 0
    for (const [chunkIndex, chunkRows] of chunks.entries()) {
      try {
        const result = await rawRequest<ReservationImportResult | ReservationImportPending>("/api/v1/imports/reservations", {
          method: "POST",
          body: JSON.stringify({
            hotelId,
            stayFrom,
            stayTo,
            rows: chunkRows,
            dryRun,
            batch: { ...batch, chunkIndex },
          }),
        })
        if (!isReservationImportPending(result)) return result
      } catch (error) {
        throw withReservationImportRowOffset(error, rowOffset)
      }
      rowOffset += chunkRows.length
    }
    throw new Error("分割取り込みの結果を受け取れませんでした")
  },

  /** 新しいテナントの立ち上げ（運営のみ） */
  provisionTenant(input: ProvisionTenantRequest): Promise<ProvisionTenantResult> {
    return rawRequest("/api/v1/platform/tenants/provision", { method: "POST", body: JSON.stringify(input) })
  },
}
