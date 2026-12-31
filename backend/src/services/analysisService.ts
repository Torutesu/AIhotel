import { rateStatus } from './competitorRates/freshness.js'
import { prisma } from '../lib/prisma.js'
import { channelLookup, listSalesChannelsService } from './salesChannelService.js'
import { getSegmentCurvesService } from './reservationAnalysis.js'
import { dayOccupancy, loadRoomClosures, loadSellableRooms, sellableRoomNights, type ClosureSpan } from './capacity.js'
import { loadOnHandRevenue } from './onHandRevenue.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import {maxOf, median, minOf} from '../lib/stats.js'
import { revenueIncludesTax, taxExcludedRevenue } from '@hotel-revenue-system/shared/pricing'
import { eachUtcDay, monthRange, todayJst } from '../lib/date.js'
import { loadMonthContext } from './dayContextService.js'
import { lastYearSameWeekday, leadDaysBetween, otbAtLead, type BookingCurvePoint } from './forecast/pace.js'
import { buildMonthPace } from './monthPace.js'
import { monthBudgetRooms } from './budgetAllocation.js'

/**
 * 年間推移 — 月単位（F-ANA-03: クォーターではなく月単位）
 */
export async function getMonthlyTrendService(hotelId: string, year: number) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  const start = new Date(Date.UTC(year, 0, 1))
  const end = new Date(Date.UTC(year + 1, 0, 1))

  const dailyData = await prisma.dailyData.findMany({
    where: { hotelId, date: { gte: start, lt: end } },
    orderBy: { date: 'asc' },
  })

  const budgets = await prisma.monthlyBudget.findMany({
    where: { hotelId, year },
  })
  const budgetByMonth = new Map(budgets.map((b) => [b.month, b]))
  // 稼働率・RevPAR の分母は販売可能室数（故障・休館を除く — 表示ルール A-01・A-03）
  const sellableOf = await loadSellableRooms(hotelId, hotel.totalRooms, start, new Date(end.getTime() - 86_400_000))

  const months = []
  for (let month = 1; month <= 12; month++) {
    const rows = dailyData.filter((d) => d.date.getUTCMonth() + 1 === month)
    // 室料が未取り込みの日も販売室数・稼働率には入れる。ADR・REV-Per は室料の分かる日だけで出す
    const rowsWithRevenue = rows.filter((d) => d.totalRevenue != null)
    const rowsWithSoldRooms = rows.filter((d) => d.soldRooms != null)
    const revenue = rowsWithRevenue.reduce((sum, d) => sum + (d.totalRevenue ?? 0), 0)
    const revenueSoldRooms = rowsWithRevenue.reduce((sum, d) => sum + (d.soldRooms ?? 0), 0)
    // 室数の分からない日の室料をADRの分子に入れると、分母の室数なしに売上だけが膨らんで単価が高く出る
    const revenueForAdr = rowsWithRevenue.filter((d) => (d.soldRooms ?? 0) > 0).reduce((sum, d) => sum + (d.totalRevenue ?? 0), 0)
    const revenueRoomNights = rowsWithRevenue.reduce((sum, d) => sum + sellableOf(d.date), 0)
    const soldRooms = rowsWithSoldRooms.reduce((sum, d) => sum + (d.soldRooms ?? 0), 0)
    const guests = rows.reduce((sum, d) => sum + (d.guests ?? 0), 0)
    const roomNights = rowsWithSoldRooms.reduce((sum, d) => sum + sellableOf(d.date), 0)
    const budget = budgetByMonth.get(month)

    months.push({
      month,
      revenue: Math.round(revenue),
      soldRooms,
      guests,
      adr: revenueSoldRooms > 0 ? Math.round(revenueForAdr / revenueSoldRooms) : null,
      occupancy: roomNights > 0 ? Math.round((soldRooms / roomNights) * 1000) / 1000 : null,
      revPar: revenueRoomNights > 0 ? Math.round(revenue / revenueRoomNights) : null,
      budgetRevenue: budget?.budgetRevenue ?? null,
      lastYearRevenue: budget?.lastYearRevenue ?? null,
      // 売上のグラフ用の従来の意味（室料のある実績日があるか）は変えない
      hasActuals: rowsWithRevenue.length > 0,
    })
  }

  return { hotelId, year, months }
}

/**
 * 競合分析（F-ANA-02: "平均"ではなくホテル別の販売価格として集計）
 */
export async function getCompetitorAnalysisService(
  hotelId: string,
  startDate: Date,
  endDate: Date
) {
  const competitors = await prisma.competitor.findMany({
    where: { hotelId, isActive: true },
    include: {
      observations: {
        where: { source: { in: ['official-breakfast', 'jtb-breakfast', 'rakuten-breakfast', 'jalan-breakfast', 'official-closed-breakfast', 'official-full-breakfast'] }, stayDate: { gte: startDate, lte: endDate } },
        orderBy: { observedAt: 'desc' },
        distinct: ['stayDate'],
        select: { stayDate: true, price2P: true, observedAt: true, source: true },
      },
      priceData: {
        where: { date: { gte: startDate, lte: endDate } },
      },
    },
  })

  return {
    hotelId,
    startDate: startDate.toISOString().slice(0, 10),
    endDate: endDate.toISOString().slice(0, 10),
    competitors: competitors.map((c) => {
      const current = c.priceData.filter(p => rateStatus(p) === 'ok')
      const last = c.priceData.map(p => p.observedAt ?? p.updatedAt).filter(Boolean).sort((a,b) => b.getTime()-a.getTime())[0]
      const summary = (key: 'price1P' | 'price2P' | 'price3P') => {
        const prices = current.map(p => p[key])
          .filter((p): p is number => p != null && p > 0)
        return { sampleSize: prices.length, minPrice: minOf(prices), maxPrice: maxOf(prices), medianPrice: median(prices) }
      }
      const byOccupancy = { 1: summary('price1P'), 2: summary('price2P'), 3: summary('price3P') }
      return {
        id: c.id,
        name: c.name,
        category: c.category,
        ...byOccupancy[1], // 旧クライアント向け
        byOccupancy,
        lastObservedAt: last?.toISOString() ?? null,
        unverified: c.priceData.filter(p => rateStatus(p) === 'unverified').length,
        stale: c.priceData.filter(p => rateStatus(p) === 'stale').length,
        availabilityNotes: (c.observations ?? []).flatMap(o => {
          const closed = o.source === 'official-closed-breakfast'
          if (!closed && (o.source !== 'official-full-breakfast' ||
              rateStatus({ date: o.stayDate, observedAt: o.observedAt }) !== 'ok')) return []
          if (current.some(p => p.date.getTime() === o.stayDate.getTime() && p.price2P &&
              (p.observedAt ?? p.updatedAt) >= o.observedAt)) return []
          return [{ date: o.stayDate.toISOString().slice(0, 10), status: closed ? 'closed' : 'soldOut',
            observedAt: o.observedAt.toISOString() }]
        }).sort((a, b) => a.date.localeCompare(b.date)),
        breakfastReference: (c.observations ?? []).flatMap(o => ['official-breakfast', 'jtb-breakfast', 'rakuten-breakfast', 'jalan-breakfast'].includes(o.source) && o.price2P && o.price2P > 0 ? [{
          source: o.source, date: o.stayDate.toISOString().slice(0, 10), price: o.price2P, stale: rateStatus({ date: o.stayDate, observedAt: o.observedAt }) !== 'ok', observedAt: o.observedAt.toISOString(),
        }] : []).sort((a, b) => a.date.localeCompare(b.date)),
      }
    }),
  }
}

/**
 * 口コミ評価点（F-ANA-04）
 */
export async function getReviewScoresService(hotelId: string) {
  // 画面は取得元ごとの最新値と月ごとの推移を出す。全体で件数を絞ると、
  // 更新が止まった取得元が新しい行へ埋もれて一覧から消える。
  // 月×取得元で一意なので、ホテル分をそのまま返しても件数は限られる
  return prisma.reviewScore.findMany({
    where: { hotelId },
    orderBy: { capturedAt: 'desc' },
  })
}

// ======================================
// 内訳の集計（#88）: チャネル別・部屋タイプ別（曜日別・日のタイプ別は monthPerformance.ts）
// ======================================
// いずれも対象月の実績だけを集計する（予測は含めない）。比較は前年同月（2026-10 PDF c分析02）。
// 集計は DB から行を取ってから純関数で行い、単体テストで固定する。

const round1 = (v: number) => Math.round(v * 10) / 10

/** 前年同月比（%）。前年の値が無ければ null（2026-10 の画面修正: 前月比はやめて前年同月比にする） */
function yoyPercent(current: number, lastYear: number | undefined): number | null {
  return lastYear && lastYear > 0 ? round1(((current - lastYear) / lastYear) * 100) : null
}

/** 構成比（%） */
function sharePercent(value: number, total: number): number {
  return total > 0 ? round1((value / total) * 100) : 0
}

export interface ChannelRow {
  channel: string
  roomsSold: number
  revenue: number
  /** 室料の分かる販売室数（ADRの分母） */
  revenueRoomsSold: number
  /** 室料の分かる行の室料（ADRの分子。室数の分からない室料は入れない） */
  revenueForAdr: number
  adr: number | null
  /** 稼働率への寄与 = そのチャネルの販売室数 ÷（客室数 × 実績のある日数） */
  occupancy: number | null
  /** 室料売上に占める割合（%） */
  revenueShare: number
  /** 販売室数に占める割合（%） */
  roomsShare: number
  /** 前年同月の実績（無ければ null） */
  lastYearRoomsSold: number | null
  lastYearRevenue: number | null
  /** 室料売上の前年同月比（%）。前年の実績が無ければ null */
  revenueYoy: number | null
  /** 販売チャネルのマスタ（設定 → 販売チャネル）の表示名・区分・手数料率。マスタに無ければ null */
  name: string | null
  category: string | null
  commissionRate: number | null
  /** 手数料を引いた売上・ネット ADR（A-06）。手数料率が未設定なら null */
  netRevenue: number | null
  netAdr: number | null
}

export interface ChannelMaster {
  code: string
  name: string
  category: string | null
  commissionRate: number | null
}

export interface ChannelCategoryRow {
  category: string
  roomsSold: number
  revenue: number
  adr: number | null
  /** 手数料率が分かるチャネルだけで出したネットの売上（分からないチャネルは売上のまま足す） */
  netRevenue: number
  netAdr: number | null
  revenueShare: number
}

interface ChannelRevenueBasis {
  /** 室料の分かる販売室数（ADRの分母） */
  revenueRoomsSold: number
  /** 室料の分かる行の室料（ADRの分子） */
  revenueForAdr: number
  /** revenueForAdr に対応するネット売上。手数料率が無ければ null */
  netRevenueForAdr: number | null
}

/** 区分ごとの集計（純関数）。区分の無いチャネルは「未分類」 */
export function aggregateChannelCategories(
  rows: ChannelRow[],
  includesTax = false,
  revenueBasis?: Map<string, ChannelRevenueBasis>
): ChannelCategoryRow[] {
  const sum = new Map<string, { roomsSold: number; revenue: number; netRevenue: number; revenueRoomsSold: number; revenueForAdr: number; netRevenueForAdr: number }>()
  for (const r of rows) {
    const key = r.category ?? '未分類'
    const acc = sum.get(key) ?? { roomsSold: 0, revenue: 0, netRevenue: 0, revenueRoomsSold: 0, revenueForAdr: 0, netRevenueForAdr: 0 }
    const basis = revenueBasis?.get(r.channel)
    const revenueRoomsSold = basis?.revenueRoomsSold ?? r.revenueRoomsSold ?? r.roomsSold
    const revenueForAdr = basis?.revenueForAdr ?? r.revenueForAdr ?? r.revenue
    acc.roomsSold += r.roomsSold
    acc.revenue += r.revenue
    acc.revenueRoomsSold += revenueRoomsSold
    acc.revenueForAdr += revenueForAdr
    // 手数料率の無いチャネルは手数料を引かずに足す（画面に注記）。税込みの定義なら税は外す（A-05）
    acc.netRevenue += r.netRevenue ?? taxExcludedRevenue(r.revenue, includesTax)
    acc.netRevenueForAdr += basis?.netRevenueForAdr ?? (r.netRevenue != null && r.revenue !== 0 ? (r.netRevenue * revenueForAdr) / r.revenue : taxExcludedRevenue(revenueForAdr, includesTax))
    sum.set(key, acc)
  }
  const total = [...sum.values()].reduce((a, b) => a + b.revenue, 0)
  return [...sum.entries()]
    .map(([category, v]) => ({
      category,
      roomsSold: v.roomsSold,
      revenue: v.revenue,
      adr: v.revenueRoomsSold > 0 ? Math.round(v.revenueForAdr / v.revenueRoomsSold) : null,
      netRevenue: Math.round(v.netRevenue),
      netAdr: v.revenueRoomsSold > 0 ? Math.round(v.netRevenueForAdr / v.revenueRoomsSold) : null,
      revenueShare: sharePercent(v.revenue, total),
    }))
    .sort((a, b) => b.revenue - a.revenue)
}

/** チャネル別の集計（純関数）。capacity = 客室数 × 実績のある日数。revenueBasis は区分ADRを同じ分母で出すための内部情報 */
export function aggregateChannelsDetailed(
  current: Array<{ channel: string; roomsSold: number | null; revenue: number | null; revenueRoomsSold?: number | null }>,
  lastYear: Array<{ channel: string; roomsSold: number | null; revenue: number | null }>,
  capacity: number,
  master: (channel: string) => ChannelMaster | undefined = () => undefined,
  /** 売上の定義（P1-2）が税込みか。ネット売上は税抜売上 ×（1 − 手数料率）（A-05） */
  includesTax = false
): { rows: ChannelRow[]; revenueBasis: Map<string, ChannelRevenueBasis> } {
  const sumBy = (rows: typeof current) => {
    const sum = new Map<string, { roomsSold: number; revenue: number; revenueRoomsSold: number; revenueForAdr: number }>()
    for (const row of rows) {
      const acc = sum.get(row.channel) ?? { roomsSold: 0, revenue: 0, revenueRoomsSold: 0, revenueForAdr: 0 }
      acc.roomsSold += row.roomsSold ?? 0
      acc.revenue += row.revenue ?? 0
      if (row.revenue != null) {
        const revenueRooms = row.revenueRoomsSold ?? row.roomsSold
        if (revenueRooms != null) {
          acc.revenueRoomsSold += revenueRooms
          // 室数の分からない室料を分子だけに入れるとADRが高く歪む。0室の売上0は分母0で結果に影響しない
          if (revenueRooms > 0) acc.revenueForAdr += row.revenue
        }
      }
      sum.set(row.channel, acc)
    }
    return sum
  }
  const sum = sumBy(current)
  const ly = sumBy(lastYear)
  const totalRevenue = [...sum.values()].reduce((a, b) => a + b.revenue, 0)
  const totalRooms = [...sum.values()].reduce((a, b) => a + b.roomsSold, 0)
  const revenueBasis = new Map<string, ChannelRevenueBasis>()
  const rows = [...sum.entries()]
    .map(([channel, v]) => {
      const before = ly.get(channel)
      const m = master(channel)
      const rate = m?.commissionRate ?? null
      const netRevenue = rate != null ? Math.round(taxExcludedRevenue(v.revenue, includesTax) * (1 - rate)) : null
      const netRevenueForAdr = rate != null ? Math.round(taxExcludedRevenue(v.revenueForAdr, includesTax) * (1 - rate)) : null
      revenueBasis.set(channel, { revenueRoomsSold: v.revenueRoomsSold, revenueForAdr: v.revenueForAdr, netRevenueForAdr })
      return {
        channel,
        roomsSold: v.roomsSold,
        revenue: Math.round(v.revenue),
        revenueRoomsSold: v.revenueRoomsSold,
        revenueForAdr: Math.round(v.revenueForAdr),
        adr: v.revenueRoomsSold > 0 ? Math.round(v.revenueForAdr / v.revenueRoomsSold) : null,
        occupancy: capacity > 0 ? Math.round((v.roomsSold / capacity) * 1000) / 1000 : null,
        revenueShare: sharePercent(v.revenue, totalRevenue),
        roomsShare: sharePercent(v.roomsSold, totalRooms),
        lastYearRoomsSold: before ? before.roomsSold : null,
        lastYearRevenue: before ? Math.round(before.revenue) : null,
        revenueYoy: yoyPercent(v.revenue, before?.revenue),
        name: m?.name ?? null,
        category: m?.category ?? null,
        commissionRate: rate,
        netRevenue,
        netAdr: netRevenueForAdr != null && v.revenueRoomsSold > 0 ? Math.round(netRevenueForAdr / v.revenueRoomsSold) : null,
      }
    })
    .sort((a, b) => b.revenue - a.revenue)
  return { rows, revenueBasis }
}

/** チャネル別の集計（純関数）。capacity = 客室数 × 実績のある日数 */
export function aggregateChannels(
  current: Array<{ channel: string; roomsSold: number | null; revenue: number | null; revenueRoomsSold?: number | null }>,
  lastYear: Array<{ channel: string; roomsSold: number | null; revenue: number | null }>,
  capacity: number,
  master: (channel: string) => ChannelMaster | undefined = () => undefined,
  includesTax = false
): ChannelRow[] {
  return aggregateChannelsDetailed(current, lastYear, capacity, master, includesTax).rows
}

export async function getChannelBreakdownService(hotelId: string, year: number, month: number) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  const { start, end } = monthRange(year, month)
  const lastYearRange = monthRange(year - 1, month)

  const [current, lastYear, channels] = await Promise.all([
    prisma.otaChannelData.findMany({
      where: { hotelId, date: { gte: start, lt: end } },
      select: { date: true, channel: true, roomsSold: true, revenue: true },
    }),
    prisma.otaChannelData.findMany({
      where: { hotelId, date: { gte: lastYearRange.start, lt: lastYearRange.end } },
      select: { channel: true, roomsSold: true, revenue: true },
    }),
    listSalesChannelsService(hotelId),
  ])
  const lookup = channelLookup(channels)
  const includesTax = revenueIncludesTax(hotel.revenueBasis)
  if (current.length > 0) {
    const dates = [...new Set(current.map((r) => r.date.getTime()))]
    const days = dates.length
    // 稼働率の分母は販売可能室数（表示ルール A-01）
    const sellableOf = await loadSellableRooms(hotelId, hotel.totalRooms, start, new Date(end.getTime() - 86_400_000))
    const capacity = dates.reduce((sum, t) => sum + sellableOf(new Date(t)), 0)
    const channelSummary = aggregateChannelsDetailed(current, lastYear, capacity, lookup, includesTax)
    const rows = channelSummary.rows
    return { hotelId, year, month, totalRooms: hotel.totalRooms, days, source: 'daily' as const, channels: rows, categories: aggregateChannelCategories(rows, includesTax, channelSummary.revenueBasis), hasChannelMaster: channels.length > 0 }
  }
  // チャネル別の日次実績が無い月は、予約明細（チャネルつき）から作る。先の日は予約済みの室数（オンハンド）
  const fromReservations = await getSegmentCurvesService(hotelId, year, month, 'channel')
  const lastYearReservations = lastYear.length > 0 ? null : await getSegmentCurvesService(hotelId, year - 1, month, 'channel')
  const toRows = (segments: typeof fromReservations.segments) =>
    segments.map((seg) => ({ channel: seg.key, roomsSold: seg.roomNights, revenue: seg.revenue, revenueRoomsSold: seg.revenueRoomNights }))
  const days = fromReservations.reservations > 0 ? Math.round((end.getTime() - start.getTime()) / 86_400_000) : 0
  const sellableOf = await loadSellableRooms(hotelId, hotel.totalRooms, start, new Date(end.getTime() - 86_400_000))
  const channelSummary = aggregateChannelsDetailed(
    toRows(fromReservations.segments),
    lastYearReservations ? toRows(lastYearReservations.segments) : lastYear,
    sellableRoomNights(sellableOf, start, days),
    lookup,
    includesTax
  )
  const rows = channelSummary.rows
  return {
    hotelId,
    year,
    month,
    totalRooms: hotel.totalRooms,
    days,
    source: fromReservations.reservations > 0 ? ('reservations' as const) : ('daily' as const),
    channels: rows,
    categories: aggregateChannelCategories(rows, includesTax, channelSummary.revenueBasis),
    hasChannelMaster: channels.length > 0,
  }
}

export interface RoomTypeRow {
  roomTypeId: string
  name: string
  code: string
  count: number
  soldRooms: number | null
  revenue: number
  /** 室料の分かる販売室数（ADRの分母） */
  revenueRoomsSold: number
  adr: number | null
  /** その部屋タイプの室数に対する稼働率（実績日数ぶん） */
  occupancy: number | null
  revenueShare: number
  roomsShare: number | null
  lastYearSoldRooms: number | null
  lastYearRevenue: number | null
  /** 室料売上の前年同月比（%） */
  revenueYoy: number | null
}

/** 部屋タイプ別の集計（純関数） */
export function aggregateRoomTypes(
  roomTypes: Array<{ id: string; name: string; code: string; count: number }>,
  rows: Array<{ roomTypeId: string; soldRooms: number | null; revenue: number | null; revenueRoomsSold?: number | null }>,
  actualDays: number,
  lastYearRows: Array<{ roomTypeId: string; soldRooms: number | null; revenue: number | null; revenueRoomsSold?: number | null }> = [],
  capacityByType?: ReadonlyMap<string, number>
): RoomTypeRow[] {
  const sumOf = (list: typeof rows, id: string) => {
    const mine = list.filter((r) => r.roomTypeId === id)
    let revenueRoomsSold = 0
    let revenueForAdr = 0
    for (const row of mine) {
      if (row.revenue == null) continue
      const rooms = row.revenueRoomsSold ?? row.soldRooms
      if (rooms == null) continue
      revenueRoomsSold += rooms
      if (rooms > 0) revenueForAdr += row.revenue
    }
    return {
      count: mine.length,
      soldRooms: mine.some((r) => r.soldRooms == null) ? null : mine.reduce((a, r) => a + (r.soldRooms ?? 0), 0),
      revenue: mine.reduce((a, r) => a + (r.revenue ?? 0), 0),
      revenueRoomsSold,
      revenueForAdr,
    }
  }
  // 構成比の分母は一覧に出す部屋タイプだけ（無効にしたタイプの実績を含めると構成比の合計が100%にならない）
  const listed = new Set(roomTypes.map((t) => t.id))
  const shown = rows.filter((r) => listed.has(r.roomTypeId))
  const totalRevenue = shown.reduce((a, r) => a + (r.revenue ?? 0), 0)
  const totalRooms = shown.some((r) => r.soldRooms == null) ? null : shown.reduce((a, r) => a + (r.soldRooms ?? 0), 0)
  return roomTypes.map((t) => {
    const { soldRooms, revenue, revenueRoomsSold, revenueForAdr } = sumOf(rows, t.id)
    const ly = sumOf(lastYearRows, t.id)
    const capacity = capacityByType?.get(t.id) ?? t.count * actualDays
    return {
      roomTypeId: t.id,
      name: t.name,
      code: t.code,
      count: t.count,
      soldRooms,
      revenue: Math.round(revenue),
      revenueRoomsSold,
      adr: revenueRoomsSold > 0 ? Math.round(revenueForAdr / revenueRoomsSold) : null,
      occupancy: soldRooms != null && capacity > 0 ? Math.round((soldRooms / capacity) * 1000) / 1000 : null,
      revenueShare: sharePercent(revenue, totalRevenue),
      roomsShare: soldRooms == null || totalRooms == null ? null : sharePercent(soldRooms, totalRooms),
      lastYearSoldRooms: ly.count > 0 ? ly.soldRooms : null,
      lastYearRevenue: ly.count > 0 ? Math.round(ly.revenue) : null,
      revenueYoy: ly.count > 0 ? yoyPercent(revenue, ly.revenue) : null,
    }
  })
}

/** タイプ別の販売可能室数の合計。ホテル全体の停止はどのタイプか分からないため、タイプに明示された停止だけを引く */
function roomTypeCapacities(
  roomTypes: Array<{ id: string; count: number }>,
  dates: Date[],
  closures: ClosureSpan[]
): Map<string, number> {
  return new Map(roomTypes.map((type) => [
    type.id,
    dates.reduce((total, date) => {
      const t = date.getTime()
      const closed = closures
        .filter((closure) => closure.roomTypeId === type.id && closure.startDate.getTime() <= t && t <= closure.endDate.getTime())
        .reduce((sum, closure) => sum + closure.rooms, 0)
      return total + Math.max(0, type.count - closed)
    }, 0),
  ]))
}

export async function getRoomTypeBreakdownService(hotelId: string, year: number, month: number) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  const { start, end } = monthRange(year, month)
  const lastYearRange = monthRange(year - 1, month)

  const [roomTypes, rows, lastYearRows] = await Promise.all([
    prisma.roomType.findMany({
      where: { hotelId, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, name: true, code: true, count: true },
    }),
    prisma.dailyRoomData.findMany({
      where: { roomType: { hotelId, isActive: true }, dailyData: { hotelId, date: { gte: start, lt: end } } },
      select: { dailyDataId: true, roomTypeId: true, soldRooms: true, revenue: true, dailyData: { select: { date: true } } },
    }),
    prisma.dailyRoomData.findMany({
      where: { roomType: { hotelId, isActive: true }, dailyData: { hotelId, date: { gte: lastYearRange.start, lt: lastYearRange.end } } },
      select: { roomTypeId: true, soldRooms: true, revenue: true },
    }),
  ])
  const actualDays = new Set(rows.map((r) => r.dailyDataId)).size
  if (rows.length > 0) {
    const dates = [...new Map(rows.map((row) => [row.dailyData.date.getTime(), row.dailyData.date])).values()]
    const closures = await loadRoomClosures(hotelId, start, new Date(end.getTime() - 86_400_000))
    const dailyRows = rows.map(({ dailyData: _dailyData, ...row }) => row)
    return {
      hotelId,
      year,
      month,
      actualDays,
      source: 'daily' as const,
      roomTypes: aggregateRoomTypes(roomTypes, dailyRows, actualDays, lastYearRows, roomTypeCapacities(roomTypes, dates, closures)),
    }
  }
  // 部屋タイプ別の日次実績が無い月は、予約明細（部屋タイプつき）から作る。先の日は予約済みの室数（オンハンド）。
  // 前年は実績が残っていればそちらを優先し、無いときだけ予約明細に倒す（チャネル別と同じ）
  const fromReservations = await getSegmentCurvesService(hotelId, year, month, 'roomType')
  const lastYear = lastYearRows.length > 0 ? null : await getSegmentCurvesService(hotelId, year - 1, month, 'roomType')
  const toRows = (segments: typeof fromReservations.segments) =>
    segments.map((seg) => ({ roomTypeId: seg.key, soldRooms: seg.roomNights, revenue: seg.revenue, revenueRoomsSold: seg.revenueRoomNights }))
  const days = Math.round((end.getTime() - start.getTime()) / 86_400_000)
  const closures = await loadRoomClosures(hotelId, start, new Date(end.getTime() - 86_400_000))
  const capacity = roomTypeCapacities(roomTypes, eachUtcDay(start, end), closures)
  return {
    hotelId,
    year,
    month,
    actualDays: fromReservations.reservations > 0 ? days : 0,
    source: fromReservations.reservations > 0 ? ('reservations' as const) : ('daily' as const),
    roomTypes: aggregateRoomTypes(roomTypes, toRows(fromReservations.segments), days, lastYear ? toRows(lastYear.segments) : lastYearRows, capacity),
  }
}

// ======================================
// 日別パフォーマンス（2026-10 の画面修正: 実績・予算差異・AI想定差異・前年比）
// ======================================

/** 1日ぶんの指標。比べる相手（予算・AI・前年）も同じ形で返し、差は画面で出す */
export interface DayMetrics {
  soldRooms: number | null
  occupancy: number | null
  adr: number | null
  revPar: number | null
  revenue: number | null
  /** 売上に含まれる室数（予約実数では室料の分かる予約だけ）。実績・予算・AIでは省略することがある */
  revenueRooms?: number | null
}

/** AI の予測を指標にする（予測稼働率 × 客室数 × 予測ADR。予測ADR が無ければ推奨価格）。純関数 */
export function aiDayMetrics(
  rec: { predictedOccupancy: number | null; predictedAdr: number | null; recommendedPrice: number | null } | undefined,
  totalRooms: number
): DayMetrics | null {
  if (!rec || rec.predictedOccupancy == null || totalRooms <= 0) return null
  const soldRooms = Math.round(totalRooms * rec.predictedOccupancy)
  const adr = rec.predictedAdr ?? rec.recommendedPrice
  const revenue = adr == null ? null : soldRooms * adr
  return {
    soldRooms,
    occupancy: rec.predictedOccupancy,
    adr: adr == null ? null : Math.round(adr),
    revPar: revenue == null ? null : Math.round(revenue / totalRooms),
    revenue: revenue == null ? null : Math.round(revenue),
  }
}

/**
 * 結果の出ていない日の予約実数（今の予約室数。今日より前の日・記録の無い日は null）。純関数。
 * 稼働率・REV-Per は販売可能室数で割る（P1-3）。予約の単価・売上は予約明細があるとき（reserved — onHandRevenue.ts）だけ
 */
export function onHandMetrics(
  day: Date,
  today: Date,
  points: BookingCurvePoint[],
  availableRooms: number,
  reserved?: { roomsWithRevenue: number; revenue: number; adr: number | null }
): DayMetrics | null {
  const lead = leadDaysBetween(today, day)
  if (lead < 0) return null
  const rooms = otbAtLead(points, lead)
  if (rooms == null) return null
  // 0室の日は売上0と分かる。室数があるのに室料のある予約が無い日は不明のままにする
  const revenue = reserved && reserved.roomsWithRevenue > 0 ? reserved.revenue : rooms === 0 ? 0 : null
  const revenueRooms = reserved ? reserved.roomsWithRevenue : rooms === 0 ? 0 : null
  return {
    soldRooms: rooms,
    occupancy: availableRooms > 0 ? Math.round((rooms / availableRooms) * 1000) / 1000 : null,
    adr: reserved?.adr ?? null,
    revPar: revenue != null && availableRooms > 0 ? Math.round(revenue / availableRooms) : null,
    revenue,
    revenueRooms,
  }
}

/**
 * 対象月の日ごとの実績と、比べる相手（日割り予算・AI の予測・前年同曜日の実績）。
 * 実績はまだ結果の出ていない日は null。AI の予測は推奨を作った日だけ（過去の日の推奨は再計算しても残る）
 */
export async function getDailyPerformanceService(hotelId: string, year: number, month: number) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  const totalRooms = hotel.totalRooms
  const { start, end } = monthRange(year, month)

  const today = todayJst()
  // 先の日の今の予約室数（予約実数）を出すため、今日以降の宿泊日の予約積上だけ読む
  const future = eachUtcDay(start, end).filter((d) => d >= today)
  const [context, actuals, recommendations, sellableOf, reservedByDate] = await Promise.all([
    loadMonthContext(hotelId, totalRooms, year, month, { curves: future, lastYearCurves: false }),
    prisma.dailyData.findMany({
      where: { hotelId, date: { gte: start, lt: end } },
      select: { date: true, soldRooms: true, occupancy: true, adr: true, revPar: true, totalRevenue: true },
    }),
    prisma.aiPriceRecommendation.findMany({
      where: { hotelId, date: { gte: start, lt: end }, roomTypeId: null },
      select: { date: true, predictedOccupancy: true, predictedAdr: true, recommendedPrice: true },
    }),
    loadSellableRooms(hotelId, totalRooms, start, end),
    loadOnHandRevenue(hotelId, start > today ? start : today, end, hotel.compCountsAsSold),
  ])

  // 部屋タイプ別の取り込みが外部キー用に作る親行・イベントやメモだけの行は、実績値が入るまで実績日として扱わない
  const hasPerformance = (a: (typeof actuals)[number]) =>
    a.soldRooms != null || a.totalRevenue != null || a.occupancy != null || a.adr != null || a.revPar != null
  const actualByDate = new Map(actuals.filter(hasPerformance).map((a) => [a.date.getTime(), a]))
  const recByDate = new Map(recommendations.map((r) => [r.date.getTime(), r]))

  const days = context.days.map((day, index) => {
    const actual = actualByDate.get(day.getTime())
    const lastYearDate = lastYearSameWeekday(day)
    const lastYear = context.lastYearDaily.get(lastYearDate.getTime())
    const budget = context.budgets[index]
    return {
      date: day.toISOString().slice(0, 10),
      // 販売可能室数（故障・休館を除く — A-01）。画面の月計の稼働率・REV-Per の分母
      availableRooms: sellableOf(day),
      actual: actual
        ? {
            soldRooms: actual.soldRooms,
            occupancy: dayOccupancy(actual, sellableOf(day)),
            adr: actual.adr == null ? null : Math.round(actual.adr),
            revPar: actual.revPar == null ? null : Math.round(actual.revPar),
            revenue: actual.totalRevenue == null ? null : Math.round(actual.totalRevenue),
          }
        : null,
      // 予約実数（結果の出ていない日の今の予約室数）。予約の単価・売上は予約明細から
      onHand: actual
        ? null
        : onHandMetrics(day, today, context.curves.get(day.getTime()) ?? [], sellableOf(day), reservedByDate.get(day.getTime())),
      budget: { soldRooms: budget.rooms, occupancy: budget.occupancy, adr: budget.adr, revPar: budget.revPar, revenue: budget.revenue },
      ai: aiDayMetrics(recByDate.get(day.getTime()), totalRooms),
      lastYearDate: lastYearDate.toISOString().slice(0, 10),
      lastYear: lastYear
        ? {
            soldRooms: lastYear.soldRooms,
            occupancy: lastYear.occupancy,
            adr: lastYear.adr == null ? null : Math.round(lastYear.adr),
            revPar: lastYear.revPar == null ? null : Math.round(lastYear.revPar),
            revenue: lastYear.totalRevenue == null ? null : Math.round(lastYear.totalRevenue),
            // 月計の前年稼働率を、今年ではなく前年の販売可能室数で割り直すために返す
            availableRooms: lastYear.availableRooms ?? null,
          }
        : null,
    }
  })

  return { hotelId, year, month, totalRooms, days }
}

/**
 * 月の予約の積み上がり（日別パフォーマンスの「月のグラフ」— 180日前 → 結果）。
 * 月の各宿泊日の「N 日前の予約室数」を足し上げ、日割り予算の合計・AI の予測の合計・前年同曜日の同じ時点と比べる
 */
export async function getMonthPaceService(hotelId: string, year: number, month: number) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  const totalRooms = hotel.totalRooms
  const { start, end } = monthRange(year, month)

  const [context, actuals, recommendations, sellableOf] = await Promise.all([
    loadMonthContext(hotelId, totalRooms, year, month),
    prisma.dailyData.findMany({ where: { hotelId, date: { gte: start, lt: end } }, select: { date: true, soldRooms: true } }),
    prisma.aiPriceRecommendation.findMany({
      where: { hotelId, date: { gte: start, lt: end }, roomTypeId: null },
      select: { date: true, predictedOccupancy: true },
    }),
    loadSellableRooms(hotelId, totalRooms, start, end),
  ])
  const actualByDate = new Map(actuals.map((a) => [a.date.getTime(), a.soldRooms]))

  const capacity = totalRooms * context.days.length
  const points = buildMonthPace({
    totalRooms,
    today: todayJst(),
    days: context.days.map((day) => {
      const lastYearKey = lastYearSameWeekday(day).getTime()
      const lastYearPoints = context.lastYearCurves.get(lastYearKey)
      const lastYearDaily = context.lastYearDaily.get(lastYearKey)
      return {
        stayDate: day,
        points: context.curves.get(day.getTime()) ?? [],
        actualSoldRooms: actualByDate.get(day.getTime()) ?? null,
        sellableRooms: sellableOf(day),
        lastYear:
          lastYearPoints || lastYearDaily
            ? { points: lastYearPoints ?? [], finalRooms: lastYearDaily?.soldRooms ?? null }
            : null,
      }
    }),
  })

  // 予算は日割りの丸めを足し上げず、月の値をそのまま使う
  const monthRooms = context.monthBudget ? monthBudgetRooms(context.monthBudget, totalRooms, context.days.length) : null
  const budgetRooms = monthRooms == null ? null : Math.round(Math.min(monthRooms, capacity))
  // AI の予測は推奨のある日だけ。月の全日にそろっていなければ比べない
  const aiRooms =
    recommendations.length === context.days.length && recommendations.every((r) => r.predictedOccupancy != null)
      ? recommendations.reduce((sum, r) => sum + Math.round(totalRooms * (r.predictedOccupancy as number)), 0)
      : null
  const occupancyOf = (rooms: number | null) => (rooms == null || capacity <= 0 ? null : Math.round((rooms / capacity) * 1000) / 1000)

  return {
    hotelId,
    year,
    month,
    totalRooms,
    days: context.days.length,
    budgetRooms,
    budgetOccupancy: occupancyOf(budgetRooms),
    aiRooms,
    aiOccupancy: occupancyOf(aiRooms),
    points,
  }
}
