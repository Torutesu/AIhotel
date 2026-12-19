// 日別価格カレンダーのタイプ別の数値（2026-10-24 の画面修正: 現在・推奨料金ランクの上のタイプ切り替え）。
// backend の pricingService（GET /pricing/calendar?roomTypeId=）と frontend のデモ（mockPricingCalendarForRoomType）で
// 同じ式を使うため shared に置く。backend は dist（shared の build）を実行時に読み込む。

/** タイプ別に見るときの配分の比（backend の ROOM_TYPE_MIX_DAYS 日のタイプ別の販売構成・単価） */
export interface RoomTypeMix {
  /** 全タイプの販売室数に占めるこのタイプの割合 */
  roomShare: number
  /** このタイプの ADR ÷ 全タイプの ADR */
  adrRatio: number
}

/** タイプ別の販売実績の合計。室料が分かる行だけの室数を ADR の分母に使う */
export interface RoomTypeTotal {
  roomTypeId: string
  /** 室料の有無に関係ない販売室数（部屋の構成比用） */
  soldRooms: number
  /** 室数と室料が分かる行だけの売上（室数不明の売上はADRに使えない） */
  revenue: number
  /** 室料が分かる行だけの販売室数（ADR用） */
  revenueSoldRooms: number
}

/** 日別のタイプ別実績を、配分の比に使う合計にする（純関数） */
export function roomTypeTotalsFrom(
  rows: Array<{ roomTypeId: string; soldRooms: number | null; revenue: number | null }>
): RoomTypeTotal[] {
  const byType = new Map<string, RoomTypeTotal>()
  for (const row of rows) {
    const total = byType.get(row.roomTypeId) ?? { roomTypeId: row.roomTypeId, soldRooms: 0, revenue: 0, revenueSoldRooms: 0 }
    const soldRooms = row.soldRooms ?? 0
    total.soldRooms += soldRooms
    if (row.revenue != null && row.soldRooms != null) {
      total.revenue += row.revenue
      total.revenueSoldRooms += soldRooms
    }
    byType.set(row.roomTypeId, total)
  }
  return [...byType.values()]
}

/**
 * タイプ別の販売実績の合計から配分の比を出す（純関数）。
 * 実績が無いホテル（取り込み前など）は客室数の比・単価は同じとみなす（fallbackShare）。
 * 部屋の構成比は全部の販売室数、ADR比は室料の分かる販売室数だけで出す
 */
export function roomTypeMixFrom(
  totals: RoomTypeTotal[],
  roomTypeId: string,
  fallbackShare: number
): RoomTypeMix {
  const allSold = totals.reduce((a, t) => a + t.soldRooms, 0)
  const allRevenue = totals.reduce((a, t) => a + t.revenue, 0)
  const allRevenueSold = totals.reduce((a, t) => a + t.revenueSoldRooms, 0)
  if (allSold <= 0) return { roomShare: fallbackShare, adrRatio: 1 }
  const type = totals.find((t) => t.roomTypeId === roomTypeId)
  const typeSold = type?.soldRooms ?? 0
  const typeRevenue = type?.revenue ?? 0
  const typeRevenueSold = type?.revenueSoldRooms ?? 0
  const allAdr = allRevenueSold > 0 ? allRevenue / allRevenueSold : 0
  const typeAdr = typeRevenueSold > 0 ? typeRevenue / typeRevenueSold : 0
  return {
    roomShare: typeSold / allSold,
    adrRatio: typeRevenueSold > 0 && allAdr > 0 ? typeAdr / allAdr : 1,
  }
}

const round3 = (v: number) => Math.round(v * 1000) / 1000

/** タイプ別に置き換える値（予算は持たないので null） */
export interface RoomTypeDayValues {
  demandLevel: DemandAlert | null
  budgetRooms: null
  budgetOccupancy: null
  budgetAdr: null
  budgetRevenue: null
  actualOccupancy: number | null
  actualAdr: number | null
  onHandRooms: number | null
  onHandGuests: number | null
  currentOccupancy: number | null
  onHandAdr: number | null
  currentRevenue: number | null
  /** 現在売上に含まれる室数（先の日は室料の分かる予約だけ） */
  currentRevenueRooms: number | null
  predictedOccupancy: number | null
  predictedAdr: number | null
  expectedRevenue: number | null
}

/**
 * ALL（全タイプの合計）の1日を、1つの部屋タイプの数値に直す（純関数 — 2026-10-24 の画面修正）。
 * - 予算: タイプ別には持たない（導入時のヒアリングによる）ので null（画面は「-」）
 * - 現在（結果・予約）: 結果の出た日はタイプ別の実績（DailyRoomData）。先の日のタイプ別の予約室数は
 *   PMS／サイトコントローラー連携まで無いので null
 * - AI の想定値: ホテル全体の予測を、過去のタイプ別の販売構成（室数の比）と単価の比で配る。
 *   部屋売り（人数で価格が変わらない）を前提にした配り方。人数売りの施設は DOR と客単価で出す（導入時に対応）
 * - 料金ランク・日のタイプ・競合はタイプ共通。需要アラートはタイプ別の予測稼働率から判定する。
 */
export function toRoomTypeDay<
  T extends {
    predictedOccupancy: number | null
    predictedAdr: number | null
    recommendedPrice: number | null
  },
>(
  day: T,
  ctx: {
    /** その日に販売できるこのタイプの室数（販売停止を引いた数。停止が無いときはタイプの室数） */
    count: number
    /** 販売停止を引く前のタイプの室数。AI の予測稼働率は客室数を分母にする。省略時は count */
    totalCount?: number
    /** ホテルの客室数（AI の予測稼働率から室数を出す） */
    hotelRooms: number
    mix: RoomTypeMix
    /** その日のタイプ別の実績。無ければ null */
    actual: { soldRooms: number | null; revenue: number | null } | null
    /** 結果の出ていない日のタイプ別の予約（予約明細から）。revenue は室料のある予約の分だけ、revenueRooms はその室数 */
    onHand?: { rooms: number; revenue: number; revenueRooms: number; guests?: number | null } | null
  }
): Omit<T, keyof RoomTypeDayValues> & RoomTypeDayValues {
  const { count, hotelRooms, mix, actual } = ctx
  const actualWithValues = actual && (actual.soldRooms != null || actual.revenue != null) ? actual : null
  const onHand = actualWithValues ? null : (ctx.onHand ?? null)
  const sold = actual?.soldRooms ?? null
  const actualOccupancy = sold != null && count > 0 ? round3(sold / count) : null
  const actualAdr = sold != null && sold > 0 && actualWithValues?.revenue != null ? Math.round(actualWithValues.revenue / sold) : null

  // 配った室数は販売できる室数を超えない。稼働率は予測の定義どおりタイプの客室数で割り、
  // 想定売上には販売できる室数で頭打ちにした同じ室数を使う
  const predictedRooms =
    day.predictedOccupancy != null ? Math.min(count, Math.round(day.predictedOccupancy * hotelRooms * mix.roomShare)) : null
  const predictionRoomsTotal = ctx.totalCount ?? count
  const predictedOccupancy = predictedRooms != null && predictionRoomsTotal > 0 ? round3(predictedRooms / predictionRoomsTotal) : null
  const predictedAdr = day.predictedAdr != null ? Math.round(day.predictedAdr * mix.adrRatio) : null
  const expectedAdrBase = day.predictedAdr ?? day.recommendedPrice
  const expectedRevenue =
    predictedRooms != null && expectedAdrBase != null ? Math.round(predictedRooms * expectedAdrBase * mix.adrRatio) : null
  // 0室の日は売上0と分かる。室数があるのに室料が無い日は、売上に入った室数を0としてADRの分母から外す
  const currentRevenue = onHand
    ? onHand.revenueRooms > 0
      ? Math.round(onHand.revenue)
      : onHand.rooms === 0
        ? 0
        : null
    : actualWithValues
      ? (actualWithValues.revenue ?? (sold === 0 ? 0 : null))
      : null
  const currentRevenueRooms = onHand ? onHand.revenueRooms : sold != null ? (actual?.revenue != null ? sold : 0) : null

  const values: RoomTypeDayValues = {
    demandLevel: demandAlertForOccupancy(predictedOccupancy),
    budgetRooms: null,
    budgetOccupancy: null,
    budgetAdr: null,
    budgetRevenue: null,
    actualOccupancy,
    actualAdr,
    onHandRooms: onHand ? onHand.rooms : sold,
    onHandGuests: onHand ? (onHand.guests ?? null) : null,
    currentOccupancy: onHand ? (count > 0 ? round3(onHand.rooms / count) : null) : actualOccupancy,
    onHandAdr: onHand ? (onHand.revenueRooms > 0 ? Math.round(onHand.revenue / onHand.revenueRooms) : null) : actualAdr,
    currentRevenue,
    currentRevenueRooms,
    predictedOccupancy,
    predictedAdr,
    expectedRevenue,
  }
  return { ...day, ...values }
}

export { rankCellKey, rankChangesError, applyRankApproval, keepRankError, withPreviousDayRanks } from './rank-approval.js'
export { bookingBalance } from './reservation-comparison.js'
export type { BookingLedgerRow, BookingBalance, BookingComparison } from './reservation-comparison.js'

export * from './kpi.js'
export type DemandAlert = 'A' | 'B' | 'C' | 'D' | 'E'
/** 既存の需要予測と同じ閾値。需要の高さであり、ダッシュボードの是正優先度とは別。 */
export function demandAlertForOccupancy(value: number | null): DemandAlert | null {
  if (value == null || !Number.isFinite(value)) return null
  if (value > 0.9) return 'A'
  if (value > 0.8) return 'B'
  if (value > 0.65) return 'C'
  if (value > 0.5) return 'D'
  return 'E'
}
export function highestDemandAlert(levels: Array<DemandAlert | null>): DemandAlert | null {
  return levels.filter((v): v is DemandAlert => v != null).sort()[0] ?? null
}
