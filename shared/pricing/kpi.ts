// 指標の表示ルール（はいむるぶしのルール確認事項 A-01〜A-10 — 導入計画 P1-10）。
// backend の集計と frontend の表示で同じ決まりを使うため shared に置く。
//
// - 稼働率は小数第1位の %、ADR・RevPAR は整数（円）
// - RevPAR = 客室売上 ÷ 販売可能室数（稼働率 × ADR では出さない）
// - DOR = 人数 ÷ 販売室数（小数第2位）、客単価 = 客室売上 ÷ 人数
// - 分母が 0 のときは値を出さない（null）。画面・帳票では KPI_EMPTY を出す。
//   A-10 は「0」か「-」かをホテルと決めていない（現地確認 H13）。「0」にすると決まったら KPI_EMPTY だけを変える

/** 値の無いところ（分母 0・データ無し）の表示。帳票・画面で共通 */
export const KPI_EMPTY = '-'

/** 割り算。分母が 0（以下）や欠けていれば null（A-10） */
export function kpiRatio(numerator: number, denominator: number | null | undefined): number | null {
  return denominator != null && denominator > 0 ? numerator / denominator : null
}

/** 稼働率などの比率（0〜1）を、表示の桁（小数第1位の %）に合わせて小数第3位で丸める */
export function roundRate(value: number | null): number | null {
  return value == null ? null : Math.round(value * 1000) / 1000
}

/** ADR・RevPAR・客単価など円の指標は整数 */
export function roundYen(value: number | null): number | null {
  return value == null ? null : Math.round(value)
}

/** DOR は小数第2位 */
export function roundDor(value: number | null): number | null {
  return value == null ? null : Math.round(value * 100) / 100
}

/** 比率（0〜1）を小数第1位の % で表す。値が無ければ KPI_EMPTY */
export function formatRatePercent(value: number | null | undefined): string {
  return value == null || Number.isNaN(value) ? KPI_EMPTY : `${(value * 100).toFixed(1)}%`
}

/** 消費税率（宿泊。入湯税・宿泊税は定額で人数・泊に掛かるので、ここでは外さない） */
export const CONSUMPTION_TAX_RATE = 0.1

/**
 * 税抜きの売上（表示ルール A-05 のネット ADR に使う）。ホテルの売上の定義（P1-2）が税込みなら消費税を外す
 */
export function taxExcludedRevenue(revenue: number, revenueIncludesTax: boolean): number {
  return revenueIncludesTax ? revenue / (1 + CONSUMPTION_TAX_RATE) : revenue
}

/** 売上の定義が税込みか（RevenueBasis の *_GROSS） */
export function revenueIncludesTax(basis: string | null | undefined): boolean {
  return basis === 'ROOM_GROSS' || basis === 'ROOM_MEAL_GROSS'
}
