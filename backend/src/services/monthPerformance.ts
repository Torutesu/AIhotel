import { prisma } from '../lib/prisma.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import { DEFAULT_WEEKEND_DAYS, eachUtcDay, monthRange, todayJst } from '../lib/date.js'
import { loadMonthContext } from './dayContextService.js'
import { loadSellableRooms } from './capacity.js'
import { loadOnHandRevenue } from './onHandRevenue.js'
import { loadDayTypeModel } from './dayTypeService.js'
import { buildDayTypeTimeline, type DayModel } from './forecast/dayType.js'
import { lastYearSameWeekday, leadDaysBetween, otbAtLead } from './forecast/pace.js'

// 曜日別・日のタイプ別パフォーマンス（2026-10 の画面修正 PDF c分析01実績推移2）。
// 「前月以前は実績値、当月以降は実績値＋予約数」「表示項目は日別パフォーマンスと同様に販売室数〜前年比」
// 「日のタイプ別は曜日別と同じ内容で、曜日の項目に日タイプ名。クリックすると対象日を表示」に合わせ、
// 結果の出た日は実績、まだの日は今の予約室数（OTB）で数える。先の日の売上は予約明細の室料（明細の無い日は数えない）。

export interface PerformanceDay {
  date: Date
  /** 実績（結果の出た日） */
  soldRooms: number | null
  revenue: number | null
  /** 今の予約室数（結果の出ていない日） */
  onHandRooms: number | null
  /** 販売可能室数（故障・休館を除く — P1-3）。無ければ客室数 */
  availableRooms?: number
  /** 結果の出ていない日の予約の売上と、その室数（予約明細の室料のある予約だけ — onHandRevenue.ts） */
  onHandRevenue?: { revenue: number; rooms: number } | null
}

export interface PerformanceLastYear {
  date: Date
  soldRooms: number | null
  revenue: number | null
  /** 前年のその日の販売可能室数。無ければ客室数 */
  availableRooms?: number | null
}

export interface PerformanceRow {
  /** 数えた日数（実績か予約の記録がある日） */
  days: number
  /** うち結果の出た日 */
  actualDays: number
  /** 販売室数 = 実績＋予約 */
  soldRooms: number
  /** うち予約（結果の出ていない日の今の予約室数） */
  onHandRooms: number
  /** 室料売上（結果の出た日の実績＋先の日の予約明細の室料） */
  revenue: number
  /** 稼働率 = 販売室数 ÷ 販売可能室数の合計 */
  occupancy: number | null
  /** ADR = 売上 ÷ 売上の分かる室数 */
  adr: number | null
  /** REV-Per = 売上 ÷ 売上の分かる日の販売可能室数の合計 */
  revPar: number | null
  /** 前年同曜日（364日前）の実績の合計（比べられる日だけ） */
  lastYear: { days: number; soldRooms: number; revenue: number; occupancy: number | null; adr: number | null } | null
  /** 対象の日（"yyyy-MM-dd"） */
  dates: string[]
}

const iso = (d: Date) => d.toISOString().slice(0, 10)
const round3 = (v: number) => Math.round(v * 1000) / 1000

/** 日の集まりを集計する（純関数） */
export function aggregatePerformance(
  days: PerformanceDay[],
  lastYear: Map<number, PerformanceLastYear>,
  totalRooms: number
): PerformanceRow {
  // 室数は不明でも室料の分かる日は結果の出た日。実績のある日に予約を足すと二重計上になるので、予約は実績の無い日だけから取る
  const isActual = (d: PerformanceDay) => d.soldRooms != null || d.revenue != null
  const counted = days.filter((d) => isActual(d) || d.onHandRooms != null)
  const actual = counted.filter(isActual)
  const onHandDays = counted.filter((d) => !isActual(d))
  const actualRooms = actual.reduce((a, d) => a + (d.soldRooms ?? 0), 0)
  const onHandRooms = onHandDays.reduce((a, d) => a + (d.onHandRooms ?? 0), 0)
  // 売上は結果の出た日の実績と、先の日の予約明細の室料（P2-6）
  const reserved = onHandDays.filter((d) => d.onHandRevenue != null && d.onHandRevenue.rooms > 0)
  // 予約0室の先の日は売上0と分かる。室料が未取り込みの実績日まで ADR・REV-Per の分母に入れると、分かっている室料を無関係の室数・日数で割って低く見せる
  const zeroReserved = onHandDays.filter((d) => d.onHandRooms === 0)
  const actualWithRevenue = actual.filter((d) => d.revenue != null)
  // 室数の分からない日の室料をADRの分子に入れると、分母の室数なしに売上だけが膨らんで単価が高く出る
  const actualWithRevenueAndRooms = actualWithRevenue.filter((d) => d.soldRooms != null)
  const revenue = actualWithRevenue.reduce((a, d) => a + (d.revenue ?? 0), 0) + reserved.reduce((a, d) => a + (d.onHandRevenue?.revenue ?? 0), 0)
  const revenueForAdr = actualWithRevenueAndRooms.reduce((a, d) => a + (d.revenue ?? 0), 0) + reserved.reduce((a, d) => a + (d.onHandRevenue?.revenue ?? 0), 0)
  const revenueRooms = actualWithRevenueAndRooms.reduce((a, d) => a + (d.soldRooms ?? 0), 0) + reserved.reduce((a, d) => a + (d.onHandRevenue?.rooms ?? 0), 0)
  const soldRooms = actualRooms + onHandRooms
  // 分母は販売可能室数の合計（A-03）。稼働率は室数の分かる日だけで出す（室数不明の日を分母に入れると低く出る）
  const capacityOf = (list: PerformanceDay[]) => list.reduce((a, d) => a + (d.availableRooms ?? totalRooms), 0)
  const capacity = capacityOf(counted.filter((d) => d.soldRooms != null || (!isActual(d) && d.onHandRooms != null)))
  const revenueCapacity = capacityOf([...actualWithRevenue, ...reserved, ...zeroReserved])

  const ly = counted.map((d) => lastYear.get(lastYearSameWeekday(d.date).getTime())).filter((v): v is PerformanceLastYear => v != null && v.soldRooms != null)
  const lyWithRevenue = ly.filter((d) => d.revenue != null)
  const lyRooms = ly.reduce((a, d) => a + (d.soldRooms ?? 0), 0)
  const lyRevenueRooms = lyWithRevenue.reduce((a, d) => a + (d.soldRooms ?? 0), 0)
  const lyRevenue = lyWithRevenue.reduce((a, d) => a + (d.revenue ?? 0), 0)

  return {
    days: counted.length,
    actualDays: actual.length,
    soldRooms,
    onHandRooms,
    revenue: Math.round(revenue),
    occupancy: capacity > 0 ? round3(soldRooms / capacity) : null,
    adr: revenueRooms > 0 ? Math.round(revenueForAdr / revenueRooms) : null,
    revPar: revenueCapacity > 0 ? Math.round(revenue / revenueCapacity) : null,
    lastYear:
      ly.length > 0
        ? {
            days: ly.length,
            soldRooms: lyRooms,
            revenue: Math.round(lyRevenue),
            // 分母は前年の販売可能室数（表示ルール A-01）
            occupancy: (() => {
              const lyCapacity = ly.reduce((a, d) => a + (d.availableRooms ?? totalRooms), 0)
              return lyCapacity > 0 ? round3(lyRooms / lyCapacity) : null
            })(),
            adr: lyRevenueRooms > 0 ? Math.round(lyRevenue / lyRevenueRooms) : null,
          }
        : null,
    dates: counted.map((d) => iso(d.date)),
  }
}

/** 月の日ごとの実績・今の予約室数・前年同曜日の実績を読む */
async function loadMonthPerformanceDays(hotelId: string, year: number, month: number) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  const totalRooms = hotel.totalRooms
  const today = todayJst()
  const { start, end } = monthRange(year, month)
  const allDays = eachUtcDay(start, end)
  const future = allDays.filter((d) => d >= today)

  const [context, actuals, recommendations, sellableOf, reservedByDate] = await Promise.all([
    loadMonthContext(hotelId, totalRooms, year, month, { curves: future, lastYearCurves: false }),
    prisma.dailyData.findMany({
      where: { hotelId, date: { gte: start, lt: end } },
      select: { date: true, soldRooms: true, totalRevenue: true },
    }),
    prisma.aiPriceRecommendation.findMany({
      where: { hotelId, roomTypeId: null, date: { gte: start, lt: end } },
      select: { date: true, predictedOccupancy: true, predictedAdr: true },
    }),
    loadSellableRooms(hotelId, totalRooms, start, end),
    loadOnHandRevenue(hotelId, start > today ? start : today, end, hotel.compCountsAsSold),
  ])
  const actualByDate = new Map(actuals.map((a) => [a.date.getTime(), a]))
  const days: PerformanceDay[] = allDays.map((date) => {
    const actual = actualByDate.get(date.getTime())
    const lead = leadDaysBetween(today, date)
    return {
      date,
      soldRooms: actual?.soldRooms ?? null,
      revenue: actual?.totalRevenue ?? null,
      onHandRooms: actual?.soldRooms == null && lead >= 0 ? otbAtLead(context.curves.get(date.getTime()) ?? [], lead) : null,
      availableRooms: sellableOf(date),
      onHandRevenue: (() => {
        const r = actual?.soldRooms == null ? reservedByDate.get(date.getTime()) : undefined
        return r ? { revenue: r.revenue, rooms: r.roomsWithRevenue } : null
      })(),
    }
  })
  const lastYear = new Map<number, PerformanceLastYear>(
    [...context.lastYearDaily.values()].map((d) => [d.date.getTime(), { date: d.date, soldRooms: d.soldRooms, revenue: d.totalRevenue, availableRooms: d.availableRooms ?? null }])
  )
  const predictedByDate = new Map(recommendations.map((r) => [r.date.getTime(), r]))
  return { hotel, totalRooms, today, days, lastYear, curves: context.curves, predictedByDate }
}

/** 曜日別（0=日〜6=土）。週末は Hotel.weekendDays で判定する */
export async function getDayOfWeekBreakdownService(hotelId: string, year: number, month: number) {
  const { hotel, totalRooms, days, lastYear } = await loadMonthPerformanceDays(hotelId, year, month)
  const weekendDays = Array.isArray(hotel.weekendDays) ? (hotel.weekendDays as number[]) : [...DEFAULT_WEEKEND_DAYS]
  return {
    hotelId,
    year,
    month,
    days: [0, 1, 2, 3, 4, 5, 6].map((dow) => ({
      dayOfWeek: dow,
      isWeekend: weekendDays.includes(dow),
      ...aggregatePerformance(days.filter((d) => d.date.getUTCDay() === dow), lastYear, totalRooms),
    })),
  }
}

/** 日のタイプ別（平日A型など）。日ごとの型は料金カレンダーと同じ判定（結果の出た日は結果、先の日は今の予約の入り方） */
export async function getDayTypeBreakdownService(hotelId: string, year: number, month: number) {
  const [{ totalRooms, today, days, lastYear, curves, predictedByDate }, model] = await Promise.all([
    loadMonthPerformanceDays(hotelId, year, month),
    loadDayTypeModel(hotelId, todayJst()),
  ])
  const typed = days.map((d) => {
    const current = buildDayTypeTimeline({
      stayDate: d.date,
      today,
      totalRooms,
      types: model.typesFor(d.date),
      points: curves.get(d.date.getTime()) ?? [],
      actualSoldRooms: d.soldRooms,
      predictedOccupancy: predictedByDate.get(d.date.getTime())?.predictedOccupancy ?? null,
      predictedAdr: predictedByDate.get(d.date.getTime())?.predictedAdr ?? null,
      actualAdr: d.soldRooms != null && d.soldRooms > 0 && d.revenue != null ? d.revenue / d.soldRooms : null,
    }).current
    return { day: d, current }
  })
  const groups = new Map<string, { name: string; model: DayModel; id: string; days: PerformanceDay[] }>()
  for (const { day, current } of typed) {
    if (!current) continue
    const group = groups.get(current.id) ?? { name: current.name, model: current.model, id: current.id, days: [] }
    group.days.push(day)
    groups.set(current.id, group)
  }
  const order = ['weekday', 'weekend', 'special']
  return {
    hotelId,
    year,
    month,
    /** 型を作れなかった日（過去の実績が足りない） */
    untypedDays: typed.filter((t) => !t.current).length,
    types: [...groups.values()]
      .sort((a, b) => order.indexOf(a.id.split('-')[0]) - order.indexOf(b.id.split('-')[0]) || a.id.localeCompare(b.id))
      .map((g) => ({ dayType: g.name, model: g.model, ...aggregatePerformance(g.days, lastYear, totalRooms) })),
  }
}
