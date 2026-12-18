import { loadRecommendationHold } from '../recommendationHold.js'
import { loadSiteControllerDays, type SiteControllerDay } from '../siteControllerCaptureService.js'
import { prisma } from '../../lib/prisma.js'
import { addUtcDays, monthRange } from '../../lib/date.js'
import { roomsAsOf } from '../monthPace.js'
import { LAST_YEAR_OFFSET_DAYS } from '../forecast/pace.js'
import { loadSellableRooms } from '../capacity.js'

// AI チャットの「質問に合わせた日ごとの材料」（D-13）。AI 解説の材料（facts.ts）は3か月の要約と30日の推奨だけなので、
// 「12/28 の残室は？」「1月の団体は？」のような日を指した質問に答えられない。質問（と開いている画面の月）から
// 見る期間を決め、その期間の日ごとの予約室数・残室・ピックアップ・前年・AI の予測と推奨料金・団体・販売停止を足す。
// 数字はすべて DB の値か、その単純な差（残室 = 販売可能 − 予約、ピックアップ = 今 − 7日前）。

const DAY_MS = 86_400_000
const iso = (d: Date) => d.toISOString().slice(0, 10)
const pct = (v: number | null | undefined) => (v == null ? null : Math.round(v * 1000) / 10)
const yen = (v: number | null | undefined) => (v == null ? null : Math.round(v))
const WEEKDAYS = ['日', '月', '火', '水', '木', '金', '土']

/** 日次実績の室料の合計と、ADRの分母になる室数。室料の無い日は分母に入れず、室数の分からない室料はADRの分子に入れない */
export function summarizeRevenueForAdr(rows: Array<{ soldRooms: number | null; totalRevenue?: number | null }>) {
  let revenue = 0
  let revenueForAdr = 0
  let revenueRooms = 0
  for (const row of rows) {
    if (row.totalRevenue == null) continue
    revenue += row.totalRevenue
    if (row.soldRooms == null || row.soldRooms <= 0) continue
    revenueForAdr += row.totalRevenue
    revenueRooms += row.soldRooms
  }
  return { revenue, revenueForAdr, revenueRooms }
}

/** 見る期間の最大日数（1か月＋前後） */
export const CHAT_FOCUS_MAX_DAYS = 31
/** 期間を指さない質問で見る日数（今日から） */
export const CHAT_DEFAULT_DAYS = 14
/** ピックアップを数える日数 */
export const CHAT_PICKUP_DAYS = 7

export interface ChatFocus {
  from: Date
  to: Date
  /** どうやって決めたか（AI に伝える） */
  reason: string
}

export interface ChatUiContext {
  tab?: string
  year?: number
  month?: number
}

/** 年の書かれていない月日は、今日から90日先に最も近い年にする（12月に「1月」→来年、「11月」→今年） */
function nearestYear(month: number, day: number, today: Date): number {
  const anchor = today.getTime() + 90 * DAY_MS
  const y = today.getUTCFullYear()
  return [y - 1, y, y + 1].reduce((best, cand) =>
    Math.abs(Date.UTC(cand, month - 1, day) - anchor) < Math.abs(Date.UTC(best, month - 1, day) - anchor) ? cand : best
  )
}

function validDate(y: number, m: number, d: number): Date | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null
  const date = new Date(Date.UTC(y, m - 1, d))
  return date.getUTCMonth() === m - 1 ? date : null
}

function monthFocus(year: number, month: number, reason: string): ChatFocus {
  const { start, end } = monthRange(year, month)
  return { from: start, to: addUtcDays(end, -1), reason }
}

const toHalfWidth = (s: string) => s.replace(/[０-９／]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))

/**
 * 質問の文と画面の月から、日ごとの材料を出す期間を決める（純粋関数）。
 * 日付 → その前後3日、月 → その月、連休の呼び名 → その期間、どれも無ければ画面の月（今月以外）、それも無ければ今日から14日
 */
export function resolveChatFocus(questions: string | string[], ui: ChatUiContext | undefined, today: Date): ChatFocus {
  const list = Array.isArray(questions) ? questions : [questions]
  // 新しい質問から順に見る。「その翌日は？」のような続きの質問は、前の質問の期間を引き継ぐ
  for (let i = list.length - 1; i >= 0; i--) {
    const found = focusFromText(list[i], today)
    if (found) return i === list.length - 1 ? found : { ...found, reason: `${found.reason}（前の質問から）` }
  }
  const year = today.getUTCFullYear()
  const month = today.getUTCMonth() + 1
  // 画面の月が今月なら「この先」を見る（月初からの過去の日は、聞かれない限り要らない）
  if (ui?.year && ui.month && !(ui.year === year && ui.month === month)) return monthFocus(ui.year, ui.month, `画面で開いている ${ui.year}年${ui.month}月`)
  return { from: today, to: addUtcDays(today, CHAT_DEFAULT_DAYS - 1), reason: `今日から${CHAT_DEFAULT_DAYS}日` }
}

/** 文の中の日付・月・期間の言葉。無ければ null */
function focusFromText(question: string, today: Date): ChatFocus | null {
  const q = toHalfWidth(question)
  const year = today.getUTCFullYear()
  const month = today.getUTCMonth() + 1

  // 2027年1月5日 / 1月5日 / 1/5 / 2027/1/5
  const dateMatch = q.match(/(?:(\d{4})\s*[年/-]\s*)?(\d{1,2})\s*(?:月\s*(\d{1,2})\s*日|\/(\d{1,2})(?![\d/]))/)
  if (dateMatch) {
    const m = Number(dateMatch[2])
    const d = Number(dateMatch[3] ?? dateMatch[4])
    const y = dateMatch[1] ? Number(dateMatch[1]) : nearestYear(m, d, today)
    const date = validDate(y, m, d)
    if (date) return { from: addUtcDays(date, -3), to: addUtcDays(date, 3), reason: `質問の日付 ${iso(date)} の前後3日` }
    // 「2月30日」のような無い日は、月の指定として扱う
    if (dateMatch[3] && m >= 1 && m <= 12) {
      const my = dateMatch[1] ? Number(dateMatch[1]) : nearestYear(m, 15, today)
      return monthFocus(my, m, `質問の月 ${my}年${m}月`)
    }
  }
  if (/年末年始|正月/.test(q)) {
    const y = month >= 6 ? year : year - 1
    return { from: new Date(Date.UTC(y, 11, 26)), to: new Date(Date.UTC(y + 1, 0, 5)), reason: '年末年始（12/26〜1/5）' }
  }
  if (/GW|ゴールデンウィーク|ゴールデンウイーク/i.test(q)) {
    const y = month <= 5 ? year : year + 1
    return { from: new Date(Date.UTC(y, 3, 26)), to: new Date(Date.UTC(y, 4, 7)), reason: 'ゴールデンウィーク（4/26〜5/7）' }
  }
  if (/お盆/.test(q)) {
    const y = month <= 8 ? year : year + 1
    return { from: new Date(Date.UTC(y, 7, 8)), to: new Date(Date.UTC(y, 7, 18)), reason: 'お盆（8/8〜8/18）' }
  }
  if (/シルバーウィーク|SW/.test(q)) {
    const y = month <= 9 ? year : year + 1
    return { from: new Date(Date.UTC(y, 8, 12)), to: new Date(Date.UTC(y, 8, 25)), reason: 'シルバーウィーク（9/12〜9/25）' }
  }
  const monthMatch = q.match(/(?:(\d{4})\s*年\s*)?(\d{1,2})\s*月(?!\s*\d{1,2}\s*日)/)
  if (monthMatch) {
    const m = Number(monthMatch[2])
    if (m >= 1 && m <= 12) {
      const y = monthMatch[1] ? Number(monthMatch[1]) : nearestYear(m, 15, today)
      return monthFocus(y, m, `質問の月 ${y}年${m}月`)
    }
  }
  if (/再来月/.test(q)) {
    const off = month + 1
    return monthFocus(year + Math.floor(off / 12), (off % 12) + 1, '再来月')
  }
  if (/来月/.test(q)) return monthFocus(month === 12 ? year + 1 : year, month === 12 ? 1 : month + 1, '来月')
  if (/先月|前月/.test(q)) return monthFocus(month === 1 ? year - 1 : year, month === 1 ? 12 : month - 1, '先月')
  if (/今月/.test(q)) return monthFocus(year, month, '今月')
  if (/来週/.test(q)) {
    const toMonday = (8 - today.getUTCDay()) % 7 || 7
    const from = addUtcDays(today, toMonday)
    return { from, to: addUtcDays(from, 6), reason: '来週（月〜日）' }
  }
  if (/明後日|あさって/.test(q)) return { from: addUtcDays(today, 2), to: addUtcDays(today, 2), reason: '明後日' }
  if (/明日/.test(q)) return { from: addUtcDays(today, 1), to: addUtcDays(today, 1), reason: '明日' }
  return null
}

export interface ChatDayFact {
  recommendationHold: string | null
  siteController: Omit<SiteControllerDay, 'receiptId' | 'receivedAt'> | null
  date: string
  weekday: string
  sellableRooms: number
  /** 販売停止（故障・休館）の室数 */
  closedRooms: number | null
  /** 結果の出た日の実績（日次実績） */
  actual: { soldRooms: number | null; occupancyPct: number | null; adr: number | null; revenue: number | null } | null
  /** 今の予約室数（予約積上の最新） */
  onBooksRooms: number | null
  /** 残室 = 販売可能 − 今の予約室数 */
  remainingRooms: number | null
  /** 直近7日で増えた予約室数（取り消しで減ることもある） */
  pickup7Days: number | null
  lastYear: { date: string; soldRooms: number | null; occupancyPct: number | null; adr: number | null; onBooksSameLead: number | null } | null
  ai: {
    predictedOccupancyPct: number | null
    predictedAdr: number | null
    recommendedRank: number | null
    /** 推奨ランクの料金（1室2名の円） */
    recommendedPrice: number | null
    demandLevel: string | null
    confidencePct: number | null
  } | null
  groups: Array<{ name: string; groupType: string | null; rooms: number; status: string; certaintyPct: number | null }>
}

export interface ChatFocusFacts {
  period: string
  reason: string
  days: ChatDayFact[]
  /** 前の月の実績（月の合計） */
  previousMonth: { month: string; soldRooms: number; occupancyPct: number | null; adr: number | null; revenue: number } | null
  /** いつ時点のデータか */
  dataAsOf: {
    /** 予約・実績の最後の取り込み（種類ごと、JST の日時） */
    lastImports: Array<{ kind: string; at: string }>
    /** AI の予測・推奨を計算した時刻 */
    forecastComputedAt: string | null
  }
}

/** 残日数 lead 以上で最も近い記録（monthPace の roomsAsOf と同じ選び方。記録そのものを返す） */
function latestPoint<T extends { daysBefore: number }>(points: T[], lead: number): T | null {
  let best: T | null = null
  for (const p of points) if (p.daysBefore >= lead && (!best || p.daysBefore < best.daysBefore)) best = p
  return best
}

const toJst = (d: Date) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')

export async function buildChatFocusFacts(hotelId: string, totalRooms: number, focus: ChatFocus, today: Date): Promise<ChatFocusFacts> {
  let { from, to } = focus
  if (Math.round((to.getTime() - from.getTime()) / DAY_MS) + 1 > CHAT_FOCUS_MAX_DAYS) to = addUtcDays(from, CHAT_FOCUS_MAX_DAYS - 1)
  const lyFrom = addUtcDays(from, -LAST_YEAR_OFFSET_DAYS)
  const lyTo = addUtcDays(to, -LAST_YEAR_OFFSET_DAYS)
  const prevMonthYear = today.getUTCMonth() === 0 ? today.getUTCFullYear() - 1 : today.getUTCFullYear()
  const prevMonth = today.getUTCMonth() === 0 ? 12 : today.getUTCMonth()
  const prevRange = monthRange(prevMonthYear, prevMonth)

  const [sellableOf, closures, actuals, curves, lyActuals, lyCurves, recs, groups, prevDaily, runs] = await Promise.all([
    loadSellableRooms(hotelId, totalRooms, from, to),
    prisma.roomClosure.findMany({ where: { hotelId, startDate: { lte: to }, endDate: { gte: from } }, select: { startDate: true, endDate: true, rooms: true } }),
    prisma.dailyData.findMany({
      where: { hotelId, date: { gte: from, lte: to } },
      select: { date: true, soldRooms: true, occupancy: true, adr: true, totalRevenue: true },
    }),
    prisma.bookingCurveData.findMany({ where: { hotelId, stayDate: { gte: from, lte: to } }, select: { stayDate: true, daysBefore: true, roomsBooked: true } }),
    prisma.dailyData.findMany({ where: { hotelId, date: { gte: lyFrom, lte: lyTo } }, select: { date: true, soldRooms: true, occupancy: true, adr: true } }),
    prisma.bookingCurveData.findMany({ where: { hotelId, stayDate: { gte: lyFrom, lte: lyTo } }, select: { stayDate: true, daysBefore: true, roomsBooked: true } }),
    prisma.aiPriceRecommendation.findMany({
      where: { hotelId, roomTypeId: null, date: { gte: from, lte: to } },
      select: { date: true, predictedOccupancy: true, predictedAdr: true, recommendedRank: true, recommendedPrice: true, demandLevel: true, confidence: true, computedAt: true },
    }),
    prisma.groupBooking.findMany({
      where: { hotelId, status: { not: 'cancelled' }, stayStartDate: { lte: to }, stayEndDate: { gte: from } },
      orderBy: { stayStartDate: 'asc' },
      take: 30,
      select: { name: true, groupType: true, rooms: true, status: true, certainty: true, stayStartDate: true, stayEndDate: true },
    }),
    prisma.dailyData.findMany({
      where: { hotelId, date: { gte: prevRange.start, lt: prevRange.end } },
      select: { date: true, soldRooms: true, totalRevenue: true, availableRooms: true },
    }),
    prisma.integrationRun.groupBy({
      by: ['kind'],
      where: { hotelId, status: 'SUCCEEDED', dryRun: false, kind: { not: 'agent-report' } },
      _max: { createdAt: true },
    }),
  ])

  const byDate = <T extends { date: Date }>(rows: T[]) => new Map(rows.map((r) => [r.date.getTime(), r]))
  const group = (rows: Array<{ stayDate: Date; daysBefore: number; roomsBooked: number }>) => {
    const map = new Map<number, typeof rows>()
    for (const r of rows) map.set(r.stayDate.getTime(), [...(map.get(r.stayDate.getTime()) ?? []), r])
    return map
  }
  const [scDays, hold] = await Promise.all([
    loadSiteControllerDays(hotelId, from, to),
    loadRecommendationHold(hotelId, from, to, today),
  ])
  // 部屋タイプ明細の外部キー用に作る実績値の無い親行は、結果として AI に渡さない
  const hasActualValues = (a: { soldRooms: number | null; occupancy: number | null; adr: number | null; totalRevenue?: number | null }) =>
    a.soldRooms != null || a.occupancy != null || a.adr != null || a.totalRevenue != null
  const actualMap = byDate(actuals.filter(hasActualValues))
  const lyMap = byDate(lyActuals.filter(hasActualValues))
  const recMap = byDate(recs)
  const curveMap = group(curves)
  const lyCurveMap = group(lyCurves)

  const days: ChatDayFact[] = []
  for (let d = from; d <= to; d = addUtcDays(d, 1)) {
    const t = d.getTime()
    const lead = Math.round((t - today.getTime()) / DAY_MS)
    const sellable = sellableOf(d)
    const closed = closures.filter((c) => c.startDate.getTime() <= t && t <= c.endDate.getTime()).reduce((s, c) => s + c.rooms, 0)
    const a = actualMap.get(t)
    const points = curveMap.get(t) ?? []
    const future = lead >= 0
    const nowPoint = future ? latestPoint(points, lead) : null
    const weekAgoPoint = future ? latestPoint(points, lead + CHAT_PICKUP_DAYS) : null
    const onBooks = nowPoint?.roomsBooked ?? null
    const lyDate = addUtcDays(d, -LAST_YEAR_OFFSET_DAYS)
    const ly = lyMap.get(lyDate.getTime())
    const lyOnBooks = future ? roomsAsOf(lyCurveMap.get(lyDate.getTime()) ?? [], lead, null) : null
    const candidate = recMap.get(t)
    const recommendationHold = hold(d, candidate?.computedAt)
    const r = recommendationHold ? undefined : candidate
    const sc = scDays.get(iso(d))
    days.push({
      date: iso(d),
      recommendationHold,
      siteController: sc ? { rankCode: sc.rankCode, capturedAt: sc.capturedAt, rateGroupCode: sc.rateGroupCode, stale: sc.stale, price1P: sc.price1P } : null,
      weekday: WEEKDAYS[d.getUTCDay()],
      sellableRooms: sellable,
      closedRooms: closed > 0 ? closed : null,
      actual: !future && a ? { soldRooms: a.soldRooms, occupancyPct: pct(a.occupancy), adr: yen(a.adr), revenue: yen(a.totalRevenue) } : null,
      onBooksRooms: onBooks,
      remainingRooms: onBooks == null ? null : Math.max(0, sellable - onBooks),
      // 今と7日前が同じ記録なら（その間に取り込みが無い）、伸びは分からない
      pickup7Days: nowPoint && weekAgoPoint && nowPoint !== weekAgoPoint ? nowPoint.roomsBooked - weekAgoPoint.roomsBooked : null,
      lastYear: ly || lyOnBooks != null
        ? { date: iso(lyDate), soldRooms: ly?.soldRooms ?? null, occupancyPct: pct(ly?.occupancy), adr: yen(ly?.adr), onBooksSameLead: lyOnBooks }
        : null,
      ai: r
        ? {
            predictedOccupancyPct: pct(r.predictedOccupancy),
            predictedAdr: yen(r.predictedAdr),
            recommendedRank: r.recommendedRank,
            recommendedPrice: r.recommendedPrice,
            demandLevel: r.demandLevel,
            confidencePct: r.confidence == null ? null : Math.round(r.confidence * 100),
          }
        : null,
      groups: groups
        .filter((g) => g.stayStartDate.getTime() <= t && t <= g.stayEndDate.getTime())
        .map((g) => ({ name: g.name, groupType: g.groupType, rooms: g.rooms, status: g.status, certaintyPct: g.certainty })),
    })
  }

  let previousMonth: ChatFocusFacts['previousMonth'] = null
  const prevActuals = prevDaily.filter((x) => x.soldRooms != null || x.totalRevenue != null)
  if (prevActuals.length > 0) {
    const sold = prevActuals.reduce((s, x) => s + (x.soldRooms ?? 0), 0)
    const revenueTotals = summarizeRevenueForAdr(prevActuals)
    const available = prevActuals.reduce((s, x) => s + (x.availableRooms ?? totalRooms), 0) + (prevRange.daysInMonth - prevActuals.length) * totalRooms
    previousMonth = {
      month: `${prevMonthYear}年${prevMonth}月`,
      soldRooms: sold,
      occupancyPct: available > 0 ? pct(sold / available) : null,
      adr: revenueTotals.revenueRooms > 0 ? Math.round(revenueTotals.revenueForAdr / revenueTotals.revenueRooms) : null,
      revenue: Math.round(revenueTotals.revenue),
    }
  }

  const computed = recs.filter(r => !hold(r.date, r.computedAt)).reduce<Date | null>((max, r) => (!max || r.computedAt > max ? r.computedAt : max), null)
  return {
    period: `${iso(from)}〜${iso(to)}`,
    reason: focus.reason,
    days,
    previousMonth,
    dataAsOf: {
      lastImports: runs.filter((r) => r._max.createdAt).map((r) => ({ kind: r.kind, at: toJst(r._max.createdAt as Date) })),
      forecastComputedAt: computed ? toJst(computed) : null,
    },
  }
}
