import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { ApiError, ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import { addUtcDays, monthRange, todayJst } from '../lib/date.js'
import {maxOf, median, minOf} from '../lib/stats.js'
import { loadMonthContext } from './dayContextService.js'
import { loadSellableRooms, sellableRoomNights } from './capacity.js'
import { loadOnHandRevenue } from './onHandRevenue.js'
import { buildDayTypeTimeline } from './forecast/dayType.js'
import { leadDaysBetween, otbAtLead } from './forecast/pace.js'
import { loadDayTypeModel } from './dayTypeService.js'
import { loadDayClassOverrides } from './dayClassService.js'
import { specialDayName } from './forecast/specialDays.js'
import { highestDemandAlert, kpiRatio, roomTypeMixFrom, roundRate, roundYen, toRoomTypeDay } from '@hotel-revenue-system/shared/pricing'

/** タイプ別の AI 想定値に使う、過去の販売構成を見る日数 */
export const ROOM_TYPE_MIX_DAYS = 90

/** タイプ別の数値に使うクエリ（その月のタイプ別の実績・過去 ROOM_TYPE_MIX_DAYS 日の販売構成・有効なタイプの室数） */
function loadRoomTypeQueries(hotelId: string, roomTypeId: string | undefined, start: Date, end: Date, today: Date) {
  const mixFrom = addUtcDays(today, -ROOM_TYPE_MIX_DAYS)
  return Promise.all([
    roomTypeId ? prisma.dailyRoomData.findMany({
      where: { roomTypeId, dailyData: { hotelId, date: { gte: start, lt: end } } },
      select: { soldRooms: true, revenue: true, dailyData: { select: { date: true } } },
    }) : Promise.resolve([]),
    prisma.dailyRoomData.groupBy({
      by: ['roomTypeId'],
      where: { roomType: { hotelId, isActive: true }, dailyData: { hotelId, date: { gte: mixFrom, lt: today } } },
      _sum: { soldRooms: true, revenue: true },
    }),
    prisma.roomType.findMany({ where: { hotelId, isActive: true }, select: { id: true, count: true } }),
  ])
}

/**
 * 日別価格カレンダー（F-DP-01）
 * 現在価格・AI推奨ランク・需要レベル・競合平均を日別に返す。
 * 2026-10 の画面修正（DP02 / DP03 / DP04）で、オペレーターが価格を決める材料として
 * 日割り予算・オンハンド（今の予約室数）・想定売上・日のタイプ（日のモデル）とその推移を足した。
 * roomTypeId を渡すと、そのタイプの数値に直して返す（2026-10-24 — toRoomTypeDay）
 */
export async function getPricingCalendarService(hotelId: string, year: number, month: number, roomTypeId?: string) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  // タイプは指定したホテルのものに限る（他ホテル・他テナントのタイプ ID は存在しない扱い）
  const roomType = roomTypeId
    ? await prisma.roomType.findFirst({ where: { id: roomTypeId, hotelId, isActive: true } })
    : null
  if (roomTypeId && !roomType) throw new NotFoundError('部屋タイプ')

  const { start, end } = monthRange(year, month)

  const today = todayJst()
  const [recommendations, dailyData, priceRanks, competitorPrices, context, dayTypeModel, typeQueries, sellableOf, onHandRevenue, dayClasses] = await Promise.all([
    prisma.aiPriceRecommendation.findMany({
      where: { hotelId, date: { gte: start, lt: end }, roomTypeId: null },
      orderBy: { date: 'asc' },
    }),
    prisma.dailyData.findMany({
      where: { hotelId, date: { gte: start, lt: end } },
    }),
    prisma.priceRank.findMany({
      where: { hotelId, isActive: true },
      orderBy: { rank: 'asc' },
    }),
    prisma.competitorPriceData.findMany({
      where: {
        date: { gte: start, lt: end },
        // 競合の削除は論理削除なので、isActive で絞らないと削除した競合の価格が
        // 代表値（中央値・最小・最大）に残り続ける（#90）
        competitor: { hotelId, isActive: true },
      },
      select: { date: true, price1P: true },
    }),
    // 前年同曜日の予約積上はカレンダーでは使わない（日のタイプは型の典型カーブで判定する）
    loadMonthContext(hotelId, hotel.totalRooms, year, month, { lastYearCurves: false }),
    loadDayTypeModel(hotelId, today),
    // タイプ別: その月のタイプ別の実績と、配分に使う過去の販売構成（有効なタイプだけで割合を出す）。ALL のときは取らない
    loadRoomTypeQueries(hotelId, roomType?.id, start, end, today),
    loadSellableRooms(hotelId, hotel.totalRooms, start, end),
    loadOnHandRevenue(hotelId, start > today ? start : today, end, hotel.compCountsAsSold),
    // ホテルが指定した休前日・休日・平日（月末の祝前日の判定に翌月1日も読む）
    loadDayClassOverrides(hotelId, start, end),
  ])

  const totalRooms = hotel.totalRooms
  const rankByNumber = new Map(priceRanks.map((r) => [r.rank, r]))
  const actualByDate = new Map(dailyData.map((d) => [d.date.toISOString().slice(0, 10), d]))

  // 競合平均（日別）
  const competitorByDate = new Map<string, number[]>()
  for (const cp of competitorPrices) {
    if (cp.price1P == null) continue
    const key = cp.date.toISOString().slice(0, 10)
    const list = competitorByDate.get(key) ?? []
    list.push(cp.price1P)
    competitorByDate.set(key, list)
  }

  const recommendationByDate = new Map(recommendations.map((r) => [r.date.toISOString().slice(0, 10), r]))

  // 暦日を軸に推奨・実績・競合を外部結合する。推奨の無い日も実績と競合価格を出す（#90）
  const calendar = context.days.map((day, index) => {
    const key = day.toISOString().slice(0, 10)
    const rec = recommendationByDate.get(key)
    const actual = actualByDate.get(key)
    const rank = rec?.recommendedRank != null ? rankByNumber.get(rec.recommendedRank) : undefined
    const compPrices = competitorByDate.get(key)
    const budget = context.budgets[index]
    const points = context.curves.get(day.getTime()) ?? []

    // オンハンド: 結果が出た日は販売室数、先の日は今の予約室数（直近3日以内の予約積上）
    const lead = leadDaysBetween(today, day)
    const onHandRooms = actual?.soldRooms ?? (lead >= 0 ? otbAtLead(points, lead) : null)
    // 先の日の稼働率は販売可能室数（故障・休館を除く — P1-3）で割る
    const sellable = sellableOf(day)
    const currentOccupancy =
      actual?.occupancy ?? (onHandRooms != null && sellable > 0 ? Math.round((onHandRooms / sellable) * 1000) / 1000 : null)
    // 先の日の予約の単価・売上は、取り込んだ予約明細から（明細の無い日は null）
    const reserved = actual ? undefined : onHandRevenue.get(day.getTime())

    // 想定売上: AI の予測稼働率 × 客室数 × 予測ADR（無ければ推奨価格）。着地シミュレーションと同じ積み方
    const expectedAdr = rec?.predictedAdr ?? rec?.recommendedPrice ?? null
    const expectedRevenue =
      rec?.predictedOccupancy != null && expectedAdr != null
        ? Math.round(Math.round(totalRooms * rec.predictedOccupancy) * expectedAdr)
        : null

    // 日のタイプ（日のモデル）: 区分（平日・週末・特日）の型のうち、今の予約の入り方に近い型。予約が進むと型が変わる
    const dayType = buildDayTypeTimeline({
      stayDate: day,
      today,
      totalRooms,
      types: dayTypeModel.typesFor(day),
      points,
      actualSoldRooms: actual?.soldRooms ?? null,
      predictedOccupancy: rec?.predictedOccupancy ?? null,
      predictedAdr: rec?.predictedAdr ?? null,
      actualAdr: actual?.adr ?? null,
    })

    return {
      date: key,
      demandLevel: rec?.demandLevel ?? null,
      recommendedRank: rec?.recommendedRank ?? null,
      recommendedPrice: rec?.recommendedPrice ?? null,
      rankLabel: rank?.label ?? null,
      price1P: rank?.price1P ?? null,
      price2P: rank?.price2P ?? null,
      price3P: rank?.price3P ?? null,
      predictedOccupancy: rec?.predictedOccupancy ?? null,
      predictedAdr: rec?.predictedAdr ?? null,
      actualOccupancy: actual?.occupancy ?? null,
      actualAdr: actual?.adr ?? null,
      // 競合料金の代表値。1社の極端な価格に引きずられない中央値を使う（C-9）
      competitorMedianPrice: median(compPrices ?? []),
      competitorMinPrice: minOf(compPrices ?? []),
      competitorMaxPrice: maxOf(compPrices ?? []),
      confidence: rec?.confidence ?? null,
      // 推奨理由（#24 E4）。推奨の無い日と、この列を足す前に作った推奨は null
      rationale: rec?.rationale ?? null,
      // 日割り予算（月次予算を前年同曜日の販売室数の比で配ったもの）
      budgetRooms: budget.rooms,
      budgetOccupancy: budget.occupancy,
      budgetAdr: budget.adr,
      budgetRevenue: budget.revenue,
      /** 日の予算の出どころ（D-13）: imported = 日別の予算を登録、ai = AI の予測の比、lastYear = 前年同曜日の比 */
      budgetSource: context.budgetSources[index],
      onHandRooms,
      currentOccupancy,
      // 予約（オンハンド）の単価・売上: 結果の出た日は実績、先の日は予約明細から（はいむるぶし導入計画 P2-6）
      onHandAdr: actual?.adr ?? reserved?.adr ?? null,
      currentRevenue: actual?.totalRevenue ?? (reserved && reserved.roomsWithRevenue > 0 ? reserved.revenue : null),
      availableRooms: sellable,
      expectedRevenue,
      dayType: dayType.current?.name ?? null,
      dayTypeModel: dayType.current?.model ?? null,
      dayTypeTypicalOccupancy: dayType.current?.typicalOccupancy ?? null,
      dayTypeHistory: dayType.history,
      // 特日の名前（祝日・祝前日・お盆など。ホテルの指定を反映）と、指定した区分（指定なしは null）。画面の曜日欄の色と表示に使う
      specialDay: specialDayName(day, dayClasses),
      dayClass: dayClasses.get(day.getTime()) ?? null,
    }
  })

  // そのホテルのいちばん上のランク（画面のランクの色分けの基準。ホテルごとに段階数が違う — F-SET-02）
  const maxRank = priceRanks.length > 0 ? priceRanks[priceRanks.length - 1].rank : null
  if (!roomType) {
    const [, totals, types] = typeQueries
    const count = types.reduce((sum, t) => sum + t.count, 0)
    const mixes = types.filter(t => t.count > 0).map(t => ({
      count: t.count, hotelRooms: totalRooms, actual: null,
      mix: roomTypeMixFrom(totals.map(v => ({roomTypeId:v.roomTypeId,soldRooms:v._sum.soldRooms ?? 0,revenue:v._sum.revenue ?? 0})), t.id, count > 0 ? t.count / count : 0),
    }))
    return { hotelId, year, month, totalRooms, maxRank, roomType: null,
      calendar: calendar.map(day => ({ ...day, demandLevel: highestDemandAlert(mixes.map(ctx => toRoomTypeDay(day, ctx).demandLevel)) })) }
  }

  const [typeActuals, mixTotals, activeTypes] = typeQueries
  const activeCount = activeTypes.reduce((a, t) => a + t.count, 0)
  const mix = roomTypeMixFrom(
    mixTotals.map((t) => ({ roomTypeId: t.roomTypeId, soldRooms: t._sum.soldRooms ?? 0, revenue: t._sum.revenue ?? 0 })),
    roomType.id,
    activeCount > 0 ? roomType.count / activeCount : 0
  )
  const typeActualByDate = new Map(typeActuals.map((a) => [a.dailyData.date.toISOString().slice(0, 10), a]))
  // 結果の出ていない日のタイプ別の予約（予約明細から）。その日にホテル全体の予約明細があれば、このタイプの予約が無い日は 0 室
  const typeOnHand = await loadOnHandRevenue(hotelId, start > today ? start : today, end, hotel.compCountsAsSold, roomType.id)
  const typeOnHandOf = (date: string) => {
    const t = new Date(`${date}T00:00:00Z`).getTime()
    if (t < today.getTime() || !onHandRevenue.has(t)) return null
    const r = typeOnHand.get(t)
    return { rooms: r?.rooms ?? 0, revenue: r?.revenue ?? 0, revenueRooms: r?.roomsWithRevenue ?? 0 }
  }

  return {
    hotelId,
    year,
    month,
    // 稼働率・月計はこのタイプの室数に対して出す
    totalRooms: roomType.count,
    maxRank,
    roomType: { id: roomType.id, name: roomType.name, count: roomType.count },
    calendar: calendar.map((day) =>
      toRoomTypeDay(day, {
        count: roomType.count,
        hotelRooms: totalRooms,
        mix,
        actual: typeActualByDate.get(day.date) ?? null,
        onHand: typeActualByDate.has(day.date) ? null : typeOnHandOf(day.date),
      })
    ),
  }
}

/**
 * 価格戦略の重み付け取得（F-DP-02）。
 *
 * まだ保存されていないホテル（新しく作ったホテルなど）は 404 にせず、需要予測が実際に使う
 * 既定値（稼働率100% — strategyWeighting.ts の OCCUPANCY_ONLY_WEIGHTS）を返す。
 * 404 だと画面がエラーになり、最初の重みを保存できなかった（#91 の作業中に判明）
 */
export async function getStrategyService(hotelId: string) {
  const config = await prisma.pricingStrategyConfig.findUnique({ where: { hotelId } })
  if (config) return config
  // 列の既定値（schema.prisma）と同じ値を返す（#17）
  return {
    id: null,
    hotelId,
    weightOccupancy: 100,
    weightAdr: 0,
    weightCompetitor: 0,
    competitorOccupancy: null,
    competitorOffsetPct: 0,
    minRank: null,
    maxRank: null,
    maxDailyRankChange: 3,
    hysteresisRanks: 1,
    dayModelAdjust: true,
    priceElasticity: 1,
    updatedByUserId: null,
    updatedAt: null,
  }
}

export interface StrategyUpdate {
  weightOccupancy?: number
  weightAdr?: number
  weightCompetitor?: number
  competitorOccupancy?: 1 | 2 | null
  competitorOffsetPct?: number
  minRank?: number | null
  maxRank?: number | null
  maxDailyRankChange?: number | null
  hysteresisRanks?: number
  dayModelAdjust?: boolean
  priceElasticity?: number
}

/**
 * 価格戦略の更新（F-DP-02 / #17）。監査対象。
 * 送られてきた項目だけを変更する（undefined は据え置き、null は「制限なし」）。重みは3つ揃って届く（validators）。
 */
export async function updateStrategyService(hotelId: string, input: StrategyUpdate, updatedByUserId: string) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  return prisma.$transaction(async (tx) => {
    const before = await tx.pricingStrategyConfig.findUnique({ where: { hotelId } })
    // 未保存のホテルでも監査ログの before は null にするため、既定値の行だけ先に用意する。
    // 一意制約があるので同時作成では片方だけが作り、両方ともこの後の条件つき更新へ進む
    if (!before) {
      const initialMinRank = input.minRank !== undefined ? input.minRank : null
      const initialMaxRank = input.maxRank !== undefined ? input.maxRank : null
      if (initialMinRank != null && initialMaxRank != null && initialMinRank > initialMaxRank) {
        throw new ApiError(400, 'バリデーションエラー', [{ field: 'minRank', message: '推奨ランクの下限は上限以下にしてください' }])
      }
      await tx.pricingStrategyConfig.createMany({ data: [{ hotelId, tenantId: hotel.tenantId }], skipDuplicates: true })
    }
    const current = before ?? (await tx.pricingStrategyConfig.findUnique({ where: { hotelId } }))
    if (!current) throw new NotFoundError('価格戦略')

    const minRank = input.minRank !== undefined ? input.minRank : current.minRank
    const maxRank = input.maxRank !== undefined ? input.maxRank : current.maxRank
    if (minRank != null && maxRank != null && minRank > maxRank) {
      throw new ApiError(400, 'バリデーションエラー', [{ field: 'minRank', message: '推奨ランクの下限は上限以下にしてください' }])
    }

    const data = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) as StrategyUpdate
    // 送らなかった側の下限・上限は、書き込み時点の値と合わせても逆転しないときだけ更新する。
    // PostgreSQL は行ロック待ちのあと WHERE を評価し直すので、同時更新で逆転する組合せは片方がここで止まる
    const invariantWheres: Prisma.PricingStrategyConfigWhereInput[] = []
    if (input.minRank !== undefined && input.maxRank === undefined && minRank != null) {
      invariantWheres.push({ OR: [{ maxRank: null }, { maxRank: { gte: minRank } }] })
    }
    if (input.maxRank !== undefined && input.minRank === undefined && maxRank != null) {
      invariantWheres.push({ OR: [{ minRank: null }, { minRank: { lte: maxRank } }] })
    }

    const updated = await tx.pricingStrategyConfig.updateMany({
      where: { hotelId, ...(invariantWheres.length > 0 ? { AND: invariantWheres } : {}) },
      data: { ...data, updatedByUserId },
    })
    if (updated.count !== 1) {
      throw new ConflictError('ほかの操作で推奨ランクの下限・上限が変わりました。画面を読み込み直してからやり直してください')
    }
    // 同じトランザクションで読み、コミット前に別の保存が入った値をこの保存の結果として返さない
    const config = await tx.pricingStrategyConfig.findUniqueOrThrow({ where: { hotelId } })

    return { before, after: config }
  })
}

// ======================================
// 推奨を固定する期間（#17 のガードレール③）
// ======================================

export async function listPricingLocksService(hotelId: string) {
  return prisma.pricingLockPeriod.findMany({
    where: { hotelId, endDate: { gte: todayJst() } },
    orderBy: { startDate: 'asc' },
  })
}

export async function createPricingLockService(
  input: { hotelId: string; startDate: Date; endDate: Date; reason?: string },
  createdByUserId: string
) {
  const hotel = await prisma.hotel.findFirst({ where: { id: input.hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  return prisma.pricingLockPeriod.create({
    data: { ...input, tenantId: hotel.tenantId, createdByUserId },
  })
}

export async function deletePricingLockService(id: string, hotelId: string) {
  const existing = await prisma.pricingLockPeriod.findFirst({ where: { id, hotelId } })
  if (!existing) throw new NotFoundError('固定期間')
  const result = await prisma.pricingLockPeriod.deleteMany({ where: { id, hotelId } })
  if (result.count === 0) throw new NotFoundError('固定期間')
  return existing
}

// ======================================
// 期間・曜日ごとの価格の幅（推奨ランクの下限・上限 — D-11）
// ======================================

export async function listPriceBoundsService(hotelId: string) {
  return prisma.priceBoundPeriod.findMany({
    where: { hotelId, endDate: { gte: todayJst() } },
    orderBy: [{ startDate: 'asc' }, { createdAt: 'asc' }],
  })
}

export async function createPriceBoundService(
  input: {
    hotelId: string
    startDate: Date
    endDate: Date
    weekdays: number[]
    minRank?: number | null
    maxRank?: number | null
    reason?: string
  },
  createdByUserId: string
) {
  const hotel = await prisma.hotel.findFirst({ where: { id: input.hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  return prisma.priceBoundPeriod.create({
    data: {
      ...input,
      weekdays: [...input.weekdays].sort((a, b) => a - b),
      minRank: input.minRank ?? null,
      maxRank: input.maxRank ?? null,
      tenantId: hotel.tenantId,
      createdByUserId,
    },
  })
}

export async function deletePriceBoundService(id: string, hotelId: string) {
  const existing = await prisma.priceBoundPeriod.findFirst({ where: { id, hotelId } })
  if (!existing) throw new NotFoundError('価格の幅')
  const result = await prisma.priceBoundPeriod.deleteMany({ where: { id, hotelId } })
  if (result.count === 0) throw new NotFoundError('価格の幅')
  return existing
}

/**
 * 月間着地シミュレーション（F-DP-04）
 */
export async function getSimulationService(hotelId: string, year: number, month: number) {
  const simulation = await prisma.monthlyLandingSimulation.findUnique({
    where: { hotelId_year_month: { hotelId, year, month } },
  })
  const budget = await prisma.monthlyBudget.findUnique({
    where: { hotelId_year_month: { hotelId, year, month } },
  })
  return { simulation, budget }
}

// ======================================
// 月間着地シミュレーションの再計算（N-5 / F-DP-04）
// ======================================

/** 着地シミュレーションの実績側 1 日ぶん */
export interface ProjectionActualDay {
  soldRooms: number | null
  totalRevenue: number | null
}

/** 着地シミュレーションの予測側 1 日ぶん（AiPriceRecommendation 由来） */
export interface ProjectionPredictedDay {
  predictedOccupancy: number | null
  predictedAdr: number | null
  recommendedPrice: number | null
}

export interface LandingProjection {
  projectedRevenue: number
  projectedRooms: number
  projectedAdr: number | null
  /** 分母（販売可能室数）が 0 のときは null（表示ルール A-10） */
  projectedOccupancy: number | null
  projectedRevPar: number | null
  /** 内訳（UI で「実績◯日＋予測◯日」と出せるように返す） */
  actualDays: number
  predictedDays: number
}

/**
 * 実績 + AI 予測から月間着地見込みを組み立てる（N-5）。
 *
 * 実績が入っている日はその値を、まだ実績が無い日は AI 予測
 * （予測稼働率 × 客室数、予測ADR）を積み上げる。
 * 予測ADR が無い日は推奨価格を代わりに使う。forecaster は ADR 実績があれば必ず
 * predictedAdr を出すので（#77）、この代替が効くのは ADR 実績がまだ無い新規ホテルだけ。
 * どちらも無い日は積み上げない
 * （0円で積むと着地ADRが不当に下がるため、日数から除外する）。
 *
 * DB に触れない純関数にしてあり、単体テストで検証する。
 */
export function computeLandingProjection(
  actuals: ProjectionActualDay[],
  predictions: ProjectionPredictedDay[],
  totalRooms: number,
  daysInMonth: number,
  /** 月の販売可能室数の合計（故障・休館を除く — 表示ルール A-01・A-03）。省略時は客室数 × 日数 */
  sellableRoomNights?: number
): LandingProjection {
  let revenue = 0
  let rooms = 0

  for (const day of actuals) {
    revenue += day.totalRevenue ?? 0
    rooms += day.soldRooms ?? 0
  }

  let predictedDays = 0
  for (const day of predictions) {
    const adr = day.predictedAdr ?? day.recommendedPrice
    if (day.predictedOccupancy == null || adr == null) continue
    const predictedRooms = Math.round(totalRooms * day.predictedOccupancy)
    revenue += predictedRooms * adr
    rooms += predictedRooms
    predictedDays += 1
  }

  const roomNights = sellableRoomNights ?? totalRooms * daysInMonth

  return {
    projectedRevenue: Math.round(revenue),
    projectedRooms: rooms,
    projectedAdr: rooms > 0 ? Math.round(revenue / rooms) : null,
    projectedOccupancy: roundRate(kpiRatio(rooms, roomNights)),
    projectedRevPar: roundYen(kpiRatio(revenue, roomNights)),
    actualDays: actuals.length,
    predictedDays,
  }
}

/**
 * 月間着地シミュレーションを再計算して保存する（N-5）。
 *
 * @@unique([hotelId, year, month]) に対する upsert なので何度実行してもよい（冪等）。
 * バッチ（jobs/daily.ts）からも同じ関数を呼ぶ。
 */
export async function recomputeSimulationService(hotelId: string, year: number, month: number) {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  const { start, end, daysInMonth } = monthRange(year, month)

  const [dailyData, recommendations] = await Promise.all([
    prisma.dailyData.findMany({
      where: { hotelId, date: { gte: start, lt: end } },
      select: { date: true, soldRooms: true, totalRevenue: true },
    }),
    prisma.aiPriceRecommendation.findMany({
      where: { hotelId, roomTypeId: null, date: { gte: start, lt: end } },
      select: { date: true, predictedOccupancy: true, predictedAdr: true, recommendedPrice: true },
    }),
  ])

  // 実績がある日は実績を優先し、AI 予測は「実績がまだ無い日」にだけ使う
  const actuals = dailyData.filter((d) => d.totalRevenue != null)
  const actualDates = new Set(actuals.map((d) => d.date.toISOString().slice(0, 10)))
  const predictions = recommendations.filter(
    (r) => !actualDates.has(r.date.toISOString().slice(0, 10))
  )

  const sellableOf = await loadSellableRooms(hotelId, hotel.totalRooms, start, new Date(end.getTime() - 86_400_000))
  const projection = computeLandingProjection(
    actuals,
    predictions,
    hotel.totalRooms,
    daysInMonth,
    sellableRoomNights(sellableOf, start, daysInMonth)
  )

  const simulation = await prisma.monthlyLandingSimulation.upsert({
    where: { hotelId_year_month: { hotelId, year, month } },
    update: {
      projectedRevenue: projection.projectedRevenue,
      projectedRooms: projection.projectedRooms,
      projectedAdr: projection.projectedAdr,
      projectedOccupancy: projection.projectedOccupancy,
      projectedRevPar: projection.projectedRevPar,
      computedAt: new Date(),
    },
    create: {
      hotelId,
      tenantId: hotel.tenantId,
      year,
      month,
      projectedRevenue: projection.projectedRevenue,
      projectedRooms: projection.projectedRooms,
      projectedAdr: projection.projectedAdr,
      projectedOccupancy: projection.projectedOccupancy,
      projectedRevPar: projection.projectedRevPar,
    },
  })

  return { simulation, actualDays: projection.actualDays, predictedDays: projection.predictedDays }
}
