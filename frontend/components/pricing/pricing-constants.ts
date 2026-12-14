// ダイナミックプライシング画面の共通定数・表示ヘルパー（U-15 で pricing-tab.tsx から分割）

import { EVENT_TYPE_OPTIONS } from "@/components/pricing/event-dialog"
import type { DayClassValue, PricingCalendarDay } from "@/lib/api"
import type { Event as HotelEvent } from "@shared/types"
import { JP_HOLIDAYS } from "@/lib/jp-holidays-data"
import { startOfTodayJst } from "@/lib/date"

export function eventTypeLabel(type: string): string {
  return EVENT_TYPE_OPTIONS.find((o) => o.value === type)?.label ?? type
}

export function impactBadgeClass(impact?: string | null): string {
  switch (impact) {
    case "high":
      return "bg-negative text-white dark:text-black"
    case "medium":
      return "bg-warning text-white dark:text-black"
    case "low":
      return "bg-primary text-primary-foreground"
    default:
      return "bg-muted text-muted-foreground"
  }
}

export function impactLabel(impact?: string | null): string {
  switch (impact) {
    case "high":
      return "影響度:高"
    case "medium":
      return "影響度:中"
    case "low":
      return "影響度:低"
    default:
      return "影響度:不明"
  }
}

export function formatEventDate(d: Date | string): string {
  const key = (typeof d === "string" ? d : d.toISOString()).slice(0, 10)
  const [, month, day] = key.split("-").map(Number)
  return `${month}/${day}`
}

export function formatEventRange(start: Date | string, end: Date | string): string {
  const s = formatEventDate(start)
  const e = formatEventDate(end)
  return s === e ? s : `${s} 〜 ${e}`
}

/** "yyyy-MM-dd" に変換する（API は日付を ISO 文字列で返す） */
function eventDateKey(value: Date | string): string {
  return (typeof value === "string" ? value : value.toISOString()).slice(0, 10)
}

/** 指定日（"yyyy-MM-dd"）にかかっている登録済みイベント（#80） */
export function eventsOnDate(events: HotelEvent[], date: string): HotelEvent[] {
  return events.filter((ev) => eventDateKey(ev.startDate) <= date && date <= eventDateKey(ev.endDate))
}

// 料金ランクのバッジカラー。ホテルのいちばん上のランク（maxRank）を5つの帯に分ける。
// 段階数はホテルごとに違う（最大 MAX_PRICE_RANKS — F-SET-02）。分からないときは seed と同じ40段階とみなす
export const DEFAULT_PRICE_RANK_COUNT = 40
export function getRankBadgeColor(rank: number, maxRank?: number | null): string {
  const count = maxRank != null && maxRank > 0 ? maxRank : DEFAULT_PRICE_RANK_COUNT
  const band = Math.ceil((rank / count) * 5)
  if (band <= 1) return "bg-primary text-primary-foreground"
  if (band <= 2) return "bg-[color:var(--chart-2)] text-white dark:text-black"
  if (band <= 3) return "bg-[color:var(--chart-4)] text-white dark:text-black"
  if (band <= 4) return "bg-warning text-white dark:text-black"
  return "bg-negative text-white dark:text-black"
}

export function demandBadgeClass(demand: string | null): string {
  switch (demand) {
    case "A":
      return "bg-primary text-primary-foreground"
    case "B":
      return "bg-[color:var(--cyan-edge)] text-white"
    case "C":
      return "bg-secondary text-secondary-foreground"
    case "D":
      return "bg-warning/15 text-warning"
    case "E":
      return "bg-negative/15 text-negative"
    default:
      return "bg-muted text-muted-foreground"
  }
}

export function demandDescription(demand: string | null): string {
  switch (demand) {
    case "A":
      return "需要が非常に高い"
    case "B":
      return "需要が高い"
    case "C":
      return "需要は平均的"
    case "D":
      return "需要が低い"
    case "E":
      return "需要が非常に低い"
    default:
      return "需要予測データがありません"
  }
}

// 祝日（内閣府「国民の祝日」— D-13。scripts/update-jp-holidays.mjs が作る一覧。バックエンドの lib/jpHolidays.ts と同じ）
const pad2 = (n: number) => String(n).padStart(2, "0")
const localIso = (date: Date) => `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`

export function holidayNameOf(date: Date): string | null {
  return JP_HOLIDAYS[localIso(date)] ?? null
}

// 特日（お盆・年末年始・GW・祝前日。バックエンドの services/forecast/specialDays.ts・lib/travelSeasons.ts と同じ判定。
// 範囲は先方の資料「外部要因と旅行（宿泊）の関連付け」の時間軸: 年末年始 12/27〜1/5、GW 4/28〜5/6、お盆は山の日〜8/16）
export function specialDayNameOf(date: Date): string | null {
  const m = date.getMonth() + 1
  const d = date.getDate()
  const mountainDay =
    Array.from({ length: 31 }, (_, i) => i + 1).find((day) => JP_HOLIDAYS[`${date.getFullYear()}-08-${pad2(day)}`] === "山の日") ?? 11
  if (m === 8 && d >= mountainDay && d <= 16) return "お盆"
  if ((m === 12 && d >= 27) || (m === 1 && d <= 5)) return "年末年始"
  if ((m === 4 && d >= 28) || (m === 5 && d <= 6)) return "GW"
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1)
  if (holidayNameOf(next) != null) return "祝前日"
  return null
}

/** 日の区分の指定の表示名（設定タブ「休前日・休日の指定」） */
export const DAY_CLASS_LABELS: Record<DayClassValue, string> = {
  HOLIDAY_EVE: "休前日",
  HOLIDAY: "休日",
  WEEKDAY: "平日",
}

/**
 * 料金カレンダーの曜日欄に出す祝日・特日。API が返した特日（ホテルの指定を反映）を優先し、無ければ画面で判定する。
 * - holiday: 祝日（赤）。休日の指定なら「休日（指定）」、平日の指定なら null
 * - special: 祝前日・お盆など（祝日の名前は holiday に出すので除く）
 * - weekendOff: 平日の指定で、週末の色を付けない
 */
export function calendarDayLabels(
  date: Date,
  day: { specialDay?: string | null; dayClass?: DayClassValue | null },
): { holiday: string | null; special: string | null; weekendOff: boolean } {
  const dayClass = day.dayClass ?? null
  const holiday =
    dayClass === "WEEKDAY" ? null : dayClass === "HOLIDAY" ? holidayNameOf(date) ?? "休日（指定）" : holidayNameOf(date)
  const special = day.specialDay !== undefined ? (day.specialDay === holiday ? null : day.specialDay) : specialDayNameOf(date)
  return { holiday, special, weekendOff: dayClass === "WEEKDAY" || dayClass === "HOLIDAY" }
}

// AI価格最適化の提案の優先度の表示（提案そのものは日次バッチが Claude API で作る — D-13）
export const PROPOSAL_LEVEL_STYLE: Record<string, { label: string; className: string }> = {
  high: { label: "優先度：高", className: "bg-negative/10 text-negative" },
  medium: { label: "優先度：中", className: "bg-warning/10 text-warning" },
  low: { label: "優先度：低", className: "bg-muted text-muted-foreground" },
}

/** 表示中の1か月分のカレンダー */
export interface MonthCalendar {
  year: number
  month: number
  /** 客室数（API が返せば） */
  totalRooms?: number
  /** そのホテルの料金ランクのいちばん上（ランクの色分けの基準） */
  maxRank?: number | null
  calendar: PricingCalendarDay[]
}

/** 料金ランクのラベル（R01 形式） */
export function rankLabelOf(rank: number): string {
  return `R${String(rank).padStart(2, "0")}`
}

/**
 * 表示月の販売開始の状況（2026-10 PDF b04「販売開始日はホテル単位で何日前と固定」）。
 * 宿泊日の daysBefore 日前に販売を始めるので、月の1日と末日の販売開始日から「販売開始前／一部販売中／全日販売中」を決める
 */
export function saleOpenStatus(
  year: number,
  month: number,
  daysBefore: number | null | undefined,
  today = startOfTodayJst(),
): { state: "before" | "partial" | "open"; firstOpen: Date; lastOpen: Date; openedThrough: Date | null } | null {
  if (daysBefore == null || daysBefore <= 0) return null
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const first = new Date(year, month - 1, 1)
  const last = new Date(year, month, 0)
  const firstOpen = new Date(year, month - 1, 1 - daysBefore)
  const lastOpen = new Date(year, month - 1, last.getDate() - daysBefore)
  if (start >= lastOpen) return { state: "open", firstOpen, lastOpen, openedThrough: last }
  if (start < firstOpen) return { state: "before", firstOpen, lastOpen, openedThrough: null }
  // 今日販売を始めた宿泊日 = 今日 + daysBefore
  const through = new Date(start.getFullYear(), start.getMonth(), start.getDate() + daysBefore)
  return { state: "partial", firstOpen, lastOpen, openedThrough: through < first ? null : through }
}

/** 日の予算の出どころ（D-13 — PricingCalendarDay.budgetSource） */
export const BUDGET_SOURCE_LABELS: Record<NonNullable<PricingCalendarDay["budgetSource"]>, string> = {
  imported: "日別予算",
  ai: "AIの予測で配分",
  lastYear: "前年同曜日で配分",
}
