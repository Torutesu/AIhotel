import { holidayName, holidayRunOf, isDayOff, type HolidayRun } from '../../lib/jpHolidays.js'
import { travelSeasonsOf } from '../../lib/travelSeasons.js'

// 特日（祝日・祝前日・お盆・年末年始・GW）の判定（2026-10 日のタイプの区分。D-13 で内閣府の祝日に置き換え、
// 年末年始・GW・お盆の範囲を先方の資料「外部要因と旅行（宿泊）の関連付け」の時間軸に合わせた）。
// 画面の曜日欄の色（frontend/components/pricing/pricing-constants.ts の holidayNameOf / specialDayNameOf）と同じ判定にする。
// 祝日は lib/jpHolidays.ts（移動祝日・振替休日・国民の休日を含む）。日付は UTC の 0時で受け取る。

const DAY_MS = 86_400_000

/** ホテルが日付ごとに指定した日の区分（DayClassOverride）。prisma の enum DayClass と同じ値 */
export type DayClassValue = 'HOLIDAY_EVE' | 'HOLIDAY' | 'WEEKDAY'
/** 日付（UTC 0時の getTime()）→ 指定した区分 */
export type DayClassOverrides = ReadonlyMap<number, DayClassValue>

export const DAY_CLASS_LABELS: Record<DayClassValue, string> = {
  HOLIDAY_EVE: '休前日',
  HOLIDAY: '休日',
  WEEKDAY: '平日',
}

const NO_OVERRIDES: DayClassOverrides = new Map()

/**
 * 休日か（指定を反映）。休日の指定 → 休み、平日の指定 → 休みでない、指定なし → 土日・祝日。
 * 休前日の指定はその日自体の休みかどうかは変えない
 */
export function isDayOffWith(date: Date, overrides: DayClassOverrides = NO_OVERRIDES): boolean {
  const own = overrides.get(date.getTime())
  if (own === 'HOLIDAY') return true
  if (own === 'WEEKDAY') return false
  return isDayOff(date)
}

/** 連休の並び（指定を反映）。休前日の指定がある泊は、翌日が平日でも「翌日が休み」の泊として扱う */
export function holidayRunWith(date: Date, overrides: DayClassOverrides = NO_OVERRIDES): HolidayRun {
  const run = holidayRunOf(date, (d) => isDayOffWith(d, overrides))
  if (overrides.get(date.getTime()) === 'HOLIDAY_EVE' && !run.beforeDayOff) {
    return { ...run, beforeDayOff: true, daysOffAhead: 1 }
  }
  return run
}

/**
 * 祝日・特日の名前（ホテルの指定を反映）。どちらでもなければ null。
 * - 平日の指定: 祝日・お盆などでも特日にしない
 * - 休日の指定: 祝日ならその名前、そうでなければ「休日（指定）」。前の泊は「祝前日」になる
 * - 休前日の指定: 「休前日（指定）」
 */
export function specialDayName(date: Date, overrides: DayClassOverrides = NO_OVERRIDES): string | null {
  const own = overrides.get(date.getTime())
  if (own === 'WEEKDAY') return null
  if (own === 'HOLIDAY') return holidayName(date) ?? '休日（指定）'
  if (own === 'HOLIDAY_EVE') return '休前日（指定）'
  const holiday = holidayName(date)
  if (holiday) return holiday
  const seasons = travelSeasonsOf(date)
  if (seasons.includes('obon')) return 'お盆'
  if (seasons.includes('yearEnd')) return '年末年始'
  if (seasons.includes('goldenWeek')) return 'GW'
  // 祝日の前の泊（休前日）。宿泊は「翌日が休み」の泊に需要が集まるため、ふだんの日の型に混ぜない
  const next = new Date(date.getTime() + DAY_MS)
  const nextOwn = overrides.get(next.getTime())
  if (nextOwn === 'HOLIDAY' || (nextOwn !== 'WEEKDAY' && holidayName(next) != null)) return '祝前日'
  return null
}
