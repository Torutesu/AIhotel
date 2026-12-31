import { rateStatus, readOwnRates } from './competitorRates/freshness.js'
import { prisma } from '../lib/prisma.js'
import { NotFoundError } from '../middlewares/errorHandler.js'
import { addUtcDays, eachUtcDay, todayJst } from '../lib/date.js'
import { loadMonthContext } from './dayContextService.js'
import { dayOccupancy, loadSellableRooms } from './capacity.js'
import { lastYearSameWeekday } from './forecast/pace.js'
import { loadStayDateSeries } from './reservationAnalysis.js'

/**
 * ブッキングカーブ（F-DAILY-01）
 * X軸 = 宿泊日までの残日数（降順で右肩上がりになる）。
 * 比べる線として、前年同曜日の予約積上（参考カーブ）・日割り予算・AI の予測・結果も返す
 */
export async function getBookingCurveService(hotelId: string, stayDate: Date) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  const totalRooms = hotel.totalRooms

  const [points, context, recommendation, actual, reservationSeries, sellableOf] = await Promise.all([
    prisma.bookingCurveData.findMany({
      where: { hotelId, stayDate },
      orderBy: { daysBefore: 'desc' },
    }),
    // 予算ADR・日割り予算・前年同曜日の予約積上（2026-10 ダッシュボードの月間BCグラフ・日別パフォーマンスの日のグラフ）
    loadMonthContext(hotelId, totalRooms, stayDate.getUTCFullYear(), stayDate.getUTCMonth() + 1, { curves: [stayDate] }),
    prisma.aiPriceRecommendation.findFirst({
      where: { hotelId, date: stayDate, roomTypeId: null },
      select: { predictedOccupancy: true, predictedAdr: true, recommendedPrice: true },
    }),
    prisma.dailyData.findUnique({
      where: { hotelId_date: { hotelId, date: stayDate } },
      select: { soldRooms: true, occupancy: true, adr: true },
    }),
    // 予約明細があれば ADR の推移と利用人数別の内訳（D-13）。部屋タイプは明細に無いので出さない
    loadStayDateSeries(hotelId, stayDate, todayJst()),
    loadSellableRooms(hotelId, totalRooms, stayDate, stayDate),
  ])

  // 稼働率は販売可能室数で割る（故障・休館を除く — P1-3）
  const availableRooms = sellableOf(stayDate)
  const occupancyOf = (rooms: number) => (availableRooms > 0 ? Math.round((rooms / availableRooms) * 1000) / 1000 : null)
  const budget = context.budgets[context.days.findIndex((d) => d.getTime() === stayDate.getTime())]
  const lastYearDate = lastYearSameWeekday(stayDate)
  const lastYear = context.lastYearDaily.get(lastYearDate.getTime())
  const predictedAdr = recommendation?.predictedAdr ?? recommendation?.recommendedPrice ?? null

  return {
    hotelId,
    stayDate: stayDate.toISOString().slice(0, 10),
    totalRooms,
    availableRooms,
    points: points.map((p) => ({
      daysBefore: p.daysBefore,
      roomsBooked: p.roomsBooked,
      occupancy: occupancyOf(p.roomsBooked),
    })),
    // 参考カーブ: 前年同曜日の予約積上。前年同曜日が特殊日なら空
    reference: {
      date: lastYearDate.toISOString().slice(0, 10),
      points: (context.lastYearCurves.get(lastYearDate.getTime()) ?? [])
        .slice()
        .sort((a, b) => b.daysBefore - a.daysBefore)
        .map((p) => ({ daysBefore: p.daysBefore, roomsBooked: p.roomsBooked, occupancy: occupancyOf(p.roomsBooked) })),
      finalRooms: lastYear?.soldRooms ?? null,
      finalOccupancy: lastYear?.occupancy ?? null,
      adr: lastYear?.adr ?? null,
    },
    budget: { rooms: budget?.rooms ?? null, occupancy: budget?.occupancy ?? null, adr: budget?.adr ?? null },
    prediction:
      recommendation?.predictedOccupancy != null
        ? {
            occupancy: recommendation.predictedOccupancy,
            rooms: Math.round(totalRooms * recommendation.predictedOccupancy),
            adr: predictedAdr,
          }
        : null,
    // 部屋タイプ明細の外部キー用に作った実績値の無い親行は、結果として扱わない
    actual: actual && (actual.soldRooms != null || actual.occupancy != null || actual.adr != null)
      ? { soldRooms: actual.soldRooms, occupancy: dayOccupancy(actual, availableRooms), adr: actual.adr }
      : null,
    ...(reservationSeries
      ? {
          adrHistory: reservationSeries.adrHistory,
          ...(reservationSeries.groupRooms ? { groupRooms: reservationSeries.groupRooms } : {}),
          breakdowns: { roomType: reservationSeries.roomType, guests: reservationSeries.guests },
        }
      : {}),
  }
}

/**
 * 自館の利用人数別価格の入力（DailyRoomData のうち価格算出に使う項目のみ）
 */
export interface OwnRoomPriceRecord {
  price1P: number | null
  price2P: number | null
  price3P: number | null
  soldRooms: number | null
}

/** 料金ランク（PriceRank のうち利用人数別価格のみ） */
export interface OwnRankPrices {
  price1P: number
  price2P: number
  price3P: number | null
}

/** 自館の利用人数別価格（1名／2名／3名）。値が無い人数は null */
export interface OwnGuestPrices {
  price1P: number | null
  price2P: number | null
  price3P: number | null
}

/**
 * 客室タイプ別の販売価格を販売室数で加重平均する。
 * 販売室数が未入力のタイプは重み1（単純平均）として扱い、
 * 有効な価格が1件も無ければ null を返す（0 で埋めない）。
 */
function weightedAverage(
  rows: OwnRoomPriceRecord[],
  pick: (row: OwnRoomPriceRecord) => number | null
): number | null {
  let weightSum = 0
  let valueSum = 0
  for (const row of rows) {
    const value = pick(row)
    if (value == null) continue
    const weight = row.soldRooms != null && row.soldRooms > 0 ? row.soldRooms : 1
    valueSum += value * weight
    weightSum += weight
  }
  return weightSum > 0 ? Math.round(valueSum / weightSum) : null
}

/**
 * ある日の自館の利用人数別価格を決める（#57）。
 *
 * 競合は 1名／2名／3名それぞれの販売価格を持つのに対し、自館側は
 * 日次ADR（人数非依存の1室あたり平均単価）しか返しておらず、
 * 画面の「自館価格」が 1名/2名/3名 で同じ値になっていた。
 *
 * 優先順位:
 *   1. 客室タイプ別の販売価格実績（DailyRoomData）— 販売室数で加重平均する
 *   2. AI 推奨ランクに対応する料金ランク（PriceRank）の人数別価格
 * どちらも無い人数は null（画面は「-」を表示し、ADR で代用しない）。
 */
export function resolveOwnGuestPrices(
  roomData: OwnRoomPriceRecord[],
  rank: OwnRankPrices | undefined
): OwnGuestPrices {
  return {
    price1P: weightedAverage(roomData, (r) => r.price1P) ?? rank?.price1P ?? null,
    price2P: weightedAverage(roomData, (r) => r.price2P) ?? rank?.price2P ?? null,
    price3P: weightedAverage(roomData, (r) => r.price3P) ?? rank?.price3P ?? null,
  }
}

/**
 * 競合価格比較（F-DAILY-03）
 * ホテル別（"平均"ではなく各ホテルの販売価格 — F-ANA-02）・利用人数別価格を返す
 */
export async function getCompetitorPricesService(
  hotelId: string,
  startDate: Date,
  endDate: Date
) {
  const [competitors, ownRecommendations, ownActuals, priceRanks] = await Promise.all([
    prisma.competitor.findMany({
      where: { hotelId, isActive: true },
      include: {
        priceData: {
          where: { date: { gte: startDate, lte: endDate } },
          orderBy: { date: 'asc' },
        },
      },
    }),
    prisma.aiPriceRecommendation.findMany({
      where: { hotelId, roomTypeId: null, date: { gte: startDate, lte: endDate } },
      orderBy: { date: 'asc' },
    }),
    prisma.dailyData.findMany({
      where: { hotelId, date: { gte: startDate, lte: endDate } },
      orderBy: { date: 'asc' },
      // 客室タイプ別の販売価格（利用人数別の自館価格の第一候補 — #57）
      include: { roomData: true },
    }),
    prisma.priceRank.findMany({ where: { hotelId, isActive: true } }),
  ])

  const hotel = await prisma.hotel.findUniqueOrThrow({ where: { id: hotelId }, select: { tenantId: true } })
  const published = await readOwnRates(hotelId, hotel.tenantId)
  const ownActualByDate = new Map(ownActuals.map((d) => [d.date.toISOString().slice(0, 10), d]))
  const ownRecommendationByDate = new Map(ownRecommendations.map((r) => [r.date.toISOString().slice(0, 10), r]))
  const rankByNumber = new Map(priceRanks.map((r) => [r.rank, r]))

  return {
    hotelId,
    startDate: startDate.toISOString().slice(0, 10),
    endDate: endDate.toISOString().slice(0, 10),
    // 自ホテル: 実績日は ADR、未来日は AI 推奨価格。
    // 利用人数別の価格は price1P / price2P / price3P に入れる（#57）
    // 暦日を軸に実績と推奨を外部結合する。推奨の無い日も実績 ADR を出す（#90）
    ownPrices: eachUtcDay(startDate, addUtcDays(endDate, 1)).map((day) => {
      const key = day.toISOString().slice(0, 10)
      const actual = ownActualByDate.get(key)
      const r = ownRecommendationByDate.get(key)
      const publicRate = published?.[key]
      const rank = r?.recommendedRank != null ? rankByNumber.get(r.recommendedRank) : undefined
      const guest = resolveOwnGuestPrices(actual?.roomData ?? [], rank)
      const actual2 = resolveOwnGuestPrices(actual?.roomData ?? [], undefined).price2P
      const public2 = publicRate?.price && rateStatus({ date: day, observedAt: new Date(publicRate.observedAt) }) === 'ok' ? publicRate.price : null
      const usePublished = !!published && day >= todayJst()
      return {
        date: key,
        price: actual?.adr != null ? Math.round(actual.adr) : (r?.recommendedPrice ?? null),
        isActual: actual?.adr != null,
        ...guest,
        price2P: usePublished ? public2 : guest.price2P,
        source2P: usePublished ? (public2 ? 'JTB公開' : 'JTB未取得') : actual2 != null ? '実績' : guest.price2P ? 'AI推奨' : null,
        publicObservedAt: publicRate?.observedAt ?? null,
      }
    }),
    competitors: competitors.map((c) => ({
      id: c.id,
      name: c.name,
      category: c.category,
      prices: c.priceData.map((p) => ({
        date: p.date.toISOString().slice(0, 10),
        price1P: rateStatus(p) === 'ok' ? p.price1P : null,
        price2P: rateStatus(p) === 'ok' ? p.price2P : null,
        price3P: rateStatus(p) === 'ok' ? p.price3P : null,
        status: rateStatus(p),
        observedAt: (p.observedAt ?? p.updatedAt).toISOString(),
        source: p.dataSource,
        reliability: p.reliability,
      })),
    })),
  }
}
