import { average } from "@/lib/format"
import { kpiRatio, roundRate, roundYen } from "@shared/pricing"

// 料金カレンダーの当月の現在値（実績が確定した日だけの合計）を出す純関数。
// 表示ルール（はいむるぶし導入計画 P1-10）: 日の値を平均せず合計の比で出す。
// ADR = 売上 ÷ 販売室数、稼働率 = 販売室数 ÷ 販売可能室数、RevPAR = 売上 ÷ 販売可能室数（OCC×ADR にしない）

export interface CurrentPerformanceDay {
  /** 結果の出た日か（API。デモなど無ければ実績の値の有無でみなす） */
  hasActual?: boolean | null
  actualOccupancy: number | null
  actualAdr: number | null
  onHandRooms: number | null
  currentRevenue: number | null
  currentRevenueRooms?: number | null
  availableRooms?: number | null
}

export interface CurrentPerformance {
  adr: number | null
  occupancy: number | null
  revPar: number | null
}

export function summarizeCurrentPerformance(days: CurrentPerformanceDay[]): CurrentPerformance {
  const actualDays = days.filter((d) => d.hasActual ?? (d.actualOccupancy != null || d.actualAdr != null))
  let revenue = 0
  let revenueForAdr = 0
  let revenueRooms = 0
  let soldRooms = 0
  let sellableRooms = 0
  let revenueSellable = 0
  for (const d of actualDays) {
    const sellable = d.availableRooms
    // 室数の分かる日だけ販売室数・稼働率に入れる（室数不明の日を分母に入れると低く出る）
    if (d.onHandRooms != null && sellable != null) {
      soldRooms += d.onHandRooms
      sellableRooms += sellable
    }
    // 室数は不明でも室料の分かる日は結果の出た日。室料は売上に入れ、ADRの分子には入れない
    // （レポート・ダッシュボード・曜日別集計と同じ分母分離。currentRevenueRooms は API が室数不明なら 0 を返す）
    if (d.currentRevenue != null) {
      revenue += d.currentRevenue
      const roomsForRevenue = d.currentRevenueRooms ?? d.onHandRooms ?? 0
      revenueRooms += roomsForRevenue
      // 室数の分からない日の室料をADRの分子に入れると、分母の室数なしに売上だけが膨らんで単価が高く出る
      if (roomsForRevenue > 0) revenueForAdr += d.currentRevenue
      // RevPAR の分母は室料の分かる日の販売可能室数。室数不明の日も販売できた部屋は存在するので分母から外さない
      if (sellable != null) revenueSellable += sellable
    }
  }
  // 販売可能室数を返さない API（デモ）のときは従来どおり日の値から
  if (actualDays.every(day => day.availableRooms == null) && revenueRooms === 0) {
    return {
      adr: average(actualDays.map((d) => d.actualAdr)),
      occupancy: average(actualDays.map((d) => d.actualOccupancy)),
      revPar: null,
    }
  }
  return {
    adr: roundYen(kpiRatio(revenueForAdr, revenueRooms)),
    occupancy: roundRate(kpiRatio(soldRooms, sellableRooms)),
    revPar: roundYen(kpiRatio(revenue, revenueSellable)),
  }
}
