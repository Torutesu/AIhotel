import { loadRecommendationHold } from './recommendationHold.js'
import { loadSiteControllerDays } from './siteControllerCaptureService.js'
import { Prisma } from '@prisma/client'
import { prisma } from '../lib/prisma.js'
import { resolveCompetitorOccupancy, COMPETITOR_PRICE_MAX_AGE_HOURS } from './forecast/strategyWeighting.js'
import { lockPricingStrategyConfig } from './pricingStrategyLock.js'
import { ApiError, ConflictError, NotFoundError } from '../middlewares/errorHandler.js'
import { addUtcDays, monthRange, todayJst } from '../lib/date.js'
import {maxOf, median, minOf} from '../lib/stats.js'
import { loadMonthContext } from './dayContextService.js'
import { loadRoomClosures, loadSellableRooms, sellableRoomNights, sellableRoomTypeRooms } from './capacity.js'
import { loadOnHandRevenue } from './onHandRevenue.js'
import { buildDayTypeTimeline } from './forecast/dayType.js'
import { leadDaysBetween, otbAtLead } from './forecast/pace.js'
import { loadDayTypeModel } from './dayTypeService.js'
import { loadDayClassOverrides } from './dayClassService.js'
import { specialDayName } from './forecast/specialDays.js'
import { highestDemandAlert, kpiRatio, roomTypeMixFrom, roomTypeTotalsFrom, roundRate, roundYen, toRoomTypeDay } from '@hotel-revenue-system/shared/pricing'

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
    prisma.dailyRoomData.findMany({
      where: { roomType: { hotelId, isActive: true }, dailyData: { hotelId, date: { gte: mixFrom, lt: today } } },
      select: { roomTypeId: true, soldRooms: true, revenue: true },
    }).then(roomTypeTotalsFrom),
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
  const [recommendations, dailyData, priceRanks, competitorPrices, context, dayTypeModel, typeQueries, sellableOf, onHandRevenue, dayClasses, roomClosures] = await Promise.all([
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
        competitor: { hotelId, isActive: true }, soldOut: false, tenantId: hotel.tenantId,
        OR: [{ reliability: null }, { reliability: { not: 'low' } }],
      },
      select: { date: true, price1P: true, price2P: true, observedAt: true, updatedAt: true },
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
    // タイプ別の販売可能室数にも同じ販売停止を使う（loadSellableRooms の中でもホテル全体用に読む）
    loadRoomClosures(hotelId, start, end),
  ])

  const [scDays, hold, strategy] = await Promise.all([
    loadSiteControllerDays(hotelId, start, addUtcDays(end, -1), roomType?.code ?? ''),
    loadRecommendationHold(hotelId, start, addUtcDays(end, -1), today),
    getStrategyService(hotelId),
  ])
  const totalRooms = hotel.totalRooms
  const typeSellableRooms = (typeId: string, total: number, dateKey: string) =>
    sellableRoomTypeRooms(total, roomClosures, new Date(`${dateKey}T00:00:00Z`), typeId)
  const rankByNumber = new Map(priceRanks.map((r) => [r.rank, r]))
  // 部屋タイプ明細の外部キー用に作る実績値の無い親行は、結果が出た日として扱わない
  const hasActualValues = (d: (typeof dailyData)[number]) =>
    d.soldRooms != null || d.totalRevenue != null || d.occupancy != null || d.adr != null || d.revPar != null
  const actualByDate = new Map(dailyData.filter(hasActualValues).map((d) => [d.date.toISOString().slice(0, 10), d]))

  const competitorPeople = resolveCompetitorOccupancy(strategy.competitorOccupancy, hotel.hotelType)
  const now = Date.now()
  const competitorByDate = new Map<string, number[]>()
  for (const cp of competitorPrices) {
    const price = competitorPeople === 2 ? cp.price2P : cp.price1P
    const age = now - (cp.observedAt ?? cp.updatedAt).getTime()
    if (price == null || price <= 0 || age < 0 || (cp.date >= today && age > COMPETITOR_PRICE_MAX_AGE_HOURS * 3600000)) continue
    const key = cp.date.toISOString().slice(0, 10)
    const list = competitorByDate.get(key) ?? []
    list.push(price)
    competitorByDate.set(key, list)
  }

  const recommendationByDate = new Map(recommendations.map((r) => [r.date.toISOString().slice(0, 10), r]))

  // 暦日を軸に推奨・実績・競合を外部結合する。推奨の無い日も実績と競合価格を出す（#90）
  const calendar = context.days.map((day, index) => {
    const key = day.toISOString().slice(0, 10)
    const candidate = recommendationByDate.get(key)
    const actual = actualByDate.get(key)
    const points = context.curves.get(day.getTime()) ?? []
    const lead = leadDaysBetween(today, day)
    const onHandRooms = actual?.soldRooms ?? (lead >= 0 ? otbAtLead(points, lead) : null)
    const sellable = sellableOf(day)
    const capacityHold = day < today ? null : sellable <= 0 ? '販売可能室数なし' :
      onHandRooms != null && onHandRooms > sellable ? '予約が販売可能室数を超過' : null
    const dataHold = capacityHold ?? hold(day, candidate?.computedAt)
    const rec = dataHold ? undefined : candidate
    const missingRank = rec?.recommendedRank != null && !rankByNumber.has(rec.recommendedRank)
    const recommendationHold = dataHold ?? (day < today ? null :
      priceRanks.length === 0 ? '料金ランク未登録' : missingRank ? '対象ランクが無効' : null)
    const rank = rec?.recommendedRank != null ? rankByNumber.get(rec.recommendedRank) : undefined
    const compPrices = competitorByDate.get(key)
    const budget = context.budgets[index]
    const currentOccupancy =
      actual?.occupancy ?? (onHandRooms != null && sellable > 0 ? Math.round((onHandRooms / sellable) * 1000) / 1000 : null)
    // 先の日の予約の単価・売上は、取り込んだ予約明細から（明細の無い日は null）。0室の日は売上0と分かる
    const reserved = actual ? undefined : onHandRevenue.get(day.getTime())
    const currentRevenue =
      actual?.totalRevenue ??
      (reserved ? (reserved.roomsWithRevenue > 0 ? reserved.revenue : reserved.rooms === 0 ? 0 : null) : onHandRooms === 0 ? 0 : null)
    // 売上に入っている室数。実績は売上のある日は販売室数、先の日は室料のある予約だけ
    const currentRevenueRooms = actual
      ? actual.soldRooms != null && actual.totalRevenue != null
        ? actual.soldRooms
        : 0
      : reserved
        ? reserved.roomsWithRevenue
        : onHandRooms === 0
          ? 0
          : null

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
      recommendationHold,
      currentScReceiptId: scDays.get(key)?.receiptId ?? null,
      currentScReceivedAt: scDays.get(key)?.receivedAt ?? null,
      currentScRankCode: scDays.get(key)?.rankCode ?? null,
      currentScCapturedAt: scDays.get(key)?.capturedAt ?? null,
      currentScStale: scDays.get(key)?.stale ?? false,
      currentScRateGroupCode: hotel.scRateGroupCode,
      demandLevel: rec?.demandLevel ?? null,
      recommendedRank: recommendationHold ? null : rec?.recommendedRank ?? null,
      recommendedPrice: recommendationHold ? null : rec?.recommendedPrice ?? null,
      rankLabel: rank?.label ?? null,
      price1P: rank?.price1P ?? null,
      price2P: rank?.price2P ?? null,
      price3P: rank?.price3P ?? null,
      predictedOccupancy: rec?.predictedOccupancy ?? null,
      predictedAdr: rec?.predictedAdr ?? null,
      // 結果の出た日か（室数不明で室料だけ分かる日を含む）。画面の月次集計が実績日を見分ける唯一の目印
      hasActual: actual != null,
      actualOccupancy: actual?.occupancy ?? null,
      actualAdr: actual?.adr ?? null,
      // 競合料金の代表値。1社の極端な価格に引きずられない中央値を使う（C-9）
      competitorPeople,
      competitorSampleCount: compPrices?.length ?? 0,
      competitorMedianPrice: median(compPrices ?? []),
      competitorMinPrice: minOf(compPrices ?? []),
      competitorMaxPrice: maxOf(compPrices ?? []),
      confidence: rec?.confidence ?? null,
      // 推奨理由（#24 E4）。推奨の無い日と、この列を足す前に作った推奨は null
      rationale: recommendationHold ? null : rec?.rationale ?? null,
      // 日割り予算（月次予算を前年同曜日の販売室数の比で配ったもの）
      budgetRooms: budget.rooms,
      budgetOccupancy: budget.occupancy,
      budgetAdr: budget.adr,
      budgetRevenue: budget.revenue,
      /** 日の予算の出どころ（D-13）: imported = 日別の予算を登録、ai = AI の予測の比、lastYear = 前年同曜日の比 */
      budgetSource: context.budgetSources[index],
      onHandRooms,
      onHandGuests: actual?.guests ?? (onHandRooms === 0 ? 0 : reserved?.guests ?? null),
      currentOccupancy,
      // 予約（オンハンド）の単価・売上: 結果の出た日は実績、先の日は予約明細から（はいむるぶし導入計画 P2-6）
      onHandAdr: actual?.adr ?? reserved?.adr ?? null,
      currentRevenue,
      currentRevenueRooms,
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
      id: t.id,
      count: t.count, hotelRooms: totalRooms, actual: null,
      mix: roomTypeMixFrom(totals, t.id, count > 0 ? t.count / count : 0),
    }))
    return { hotelId, year, month, totalRooms, maxRank, roomType: null,
      calendar: calendar.map(day => ({
        ...day,
        demandLevel: highestDemandAlert(mixes.map(ctx =>
          toRoomTypeDay(day, { ...ctx, count: typeSellableRooms(ctx.id, ctx.count, day.date), totalCount: ctx.count }).demandLevel
        )),
      })) }
  }

  const [typeActuals, mixTotals, activeTypes] = typeQueries
  const activeCount = activeTypes.reduce((a, t) => a + t.count, 0)
  const mix = roomTypeMixFrom(
    mixTotals,
    roomType.id,
    activeCount > 0 ? roomType.count / activeCount : 0
  )
  const typeActualByDate = new Map(typeActuals.map((a) => [a.dailyData.date.toISOString().slice(0, 10), a]))
  // 結果の出ていない日のタイプ別の予約（予約明細から）。その日にホテル全体の予約明細があれば、このタイプの予約が無い日は 0 室
  const typeOnHand = await loadOnHandRevenue(hotelId, start > today ? start : today, end, hotel.compCountsAsSold, roomType.id)
  const typeOnHandOf = (date: string, knownZero: boolean) => {
    const t = new Date(`${date}T00:00:00Z`).getTime()
    if (t < today.getTime() || (!knownZero && !onHandRevenue.has(t))) return null
    const r = typeOnHand.get(t)
    return { rooms: r?.rooms ?? 0, revenue: r?.revenue ?? 0, revenueRooms: r?.roomsWithRevenue ?? 0, guests: r ? r.guests : 0 }
  }

  return {
    hotelId,
    year,
    month,
    // 稼働率・月計はこのタイプの室数に対して出す
    totalRooms: roomType.count,
    maxRank,
    roomType: { id: roomType.id, name: roomType.name, count: roomType.count },
    calendar: calendar.map((day) => {
      const sellable = typeSellableRooms(roomType.id, roomType.count, day.date)
      return toRoomTypeDay({ ...day, availableRooms: sellable }, {
        count: sellable,
        totalCount: roomType.count,
        hotelRooms: totalRooms,
        mix,
        actual: typeActualByDate.get(day.date) ?? null,
        onHand: typeOnHandOf(day.date, day.onHandRooms === 0),
      })
    }),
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
    // 監査ログへ渡す before は、ほかの保存を待ったあとの値にする。
    // 行ロックまでは読まず、未保存なら既定値の行を作ってからロックする
    const { before, current } = await lockPricingStrategyConfig(tx, hotelId, hotel.tenantId)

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
  return prisma.$transaction(async (tx) => {
    // 予測の入れ替えと同じ鍵で直列化する。登録の途中で再計算が進むと、
    // 登録済みになるはずの期間を古い判定で上書きすることがある
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('forecast-replace'), hashtext(${input.hotelId}))`
    return tx.pricingLockPeriod.create({
      data: { ...input, tenantId: hotel.tenantId, createdByUserId },
    })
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

async function lockPriceBounds(tx: Prisma.TransactionClient, hotelId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('price-bound-write'), hashtext(${hotelId}))`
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
  return prisma.$transaction(async (tx) => {
    // createdAt はトランザクション開始時刻になるため、ロック待ちした登録が先に作られた行より古くなる。
    // 重なった期間は「後から登録したもの優先」なので、直列化したうえで登録順に増える時刻を入れる
    await lockPriceBounds(tx, input.hotelId)
    const latest = await tx.priceBoundPeriod.findFirst({
      where: { hotelId: input.hotelId },
      orderBy: { createdAt: 'desc' },
      select: { createdAt: true },
    })
    const now = new Date()
    const createdAt = latest && latest.createdAt.getTime() >= now.getTime()
      ? new Date(latest.createdAt.getTime() + 1)
      : now
    return tx.priceBoundPeriod.create({
      data: {
        ...input,
        weekdays: [...input.weekdays].sort((a, b) => a - b),
        minRank: input.minRank ?? null,
        maxRank: input.maxRank ?? null,
        tenantId: hotel.tenantId,
        createdByUserId,
        createdAt,
      },
    })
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
  projectedRevenue: number | null
  projectedRooms: number | null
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
 * 単価がどちらも無い日も室数・稼働率には積み、売上は「不明」（null）にする
 * （0円で積むと着地売上・ADR が不当に下がり、予算未達の誤報になるため）。
 * 積み上げる日が1日も無ければ、すべて null（0 と見せない）。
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
  let revenueForAdr = 0
  let rooms = 0
  let revenueRooms = 0

  for (const day of actuals) {
    revenue += day.totalRevenue ?? 0
    rooms += day.soldRooms ?? 0
    if (day.totalRevenue != null && day.soldRooms != null && day.soldRooms > 0) {
      revenueForAdr += day.totalRevenue
      revenueRooms += day.soldRooms
    }
  }

  let predictedDays = 0
  let unpricedDays = 0
  for (const day of predictions) {
    const adr = day.predictedAdr ?? day.recommendedPrice
    if (day.predictedOccupancy == null) continue
    const predictedRooms = Math.round(totalRooms * day.predictedOccupancy)
    if (adr == null) {
      rooms += predictedRooms
      predictedDays += 1
      unpricedDays += 1
      continue
    }
    const predictedRevenue = predictedRooms * adr
    revenue += predictedRevenue
    revenueForAdr += predictedRevenue
    rooms += predictedRooms
    revenueRooms += predictedRooms
    predictedDays += 1
  }

  const roomNights = sellableRoomNights ?? totalRooms * daysInMonth
  // 欠損した実績をゼロで月計に含めない。ADR は両方が判明した日だけで計算する。
  const hasDays = actuals.length + predictedDays > 0
  const revenueKnown = hasDays && unpricedDays === 0 && actuals.every(day => day.totalRevenue != null)
  const roomsKnown = hasDays && actuals.every(day => day.soldRooms != null)

  return {
    projectedRevenue: revenueKnown ? Math.round(revenue) : null,
    projectedRooms: roomsKnown ? rooms : null,
    projectedAdr: revenueRooms > 0 ? Math.round(revenueForAdr / revenueRooms) : null,
    projectedOccupancy: roomsKnown ? roundRate(kpiRatio(rooms, roomNights)) : null,
    projectedRevPar: revenueKnown ? roundYen(kpiRatio(revenue, roomNights)) : null,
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

  return prisma.$transaction(async (tx) => {
    // 読み取りから保存までをホテル単位で直列化する。直列化しないと、古い入力で始まった再計算が
    // 新しい入力で終わった再計算をあとから上書きし、着地見込みが古い値に戻ることがある
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('simulation-recompute'), hashtext(${hotelId}))`

    const { start, end, daysInMonth } = monthRange(year, month)

    const [dailyData, recommendations] = await Promise.all([
      tx.dailyData.findMany({
        where: { hotelId, date: { gte: start, lt: end } },
        select: { date: true, soldRooms: true, totalRevenue: true },
      }),
      tx.aiPriceRecommendation.findMany({
        where: { hotelId, roomTypeId: null, date: { gte: start, lt: end } },
        select: { date: true, predictedOccupancy: true, predictedAdr: true, recommendedPrice: true },
      }),
    ])

    // 実績がある日は実績を優先し、AI 予測は「実績がまだ無い日」にだけ使う。
    // 室料が未取り込みでも販売室数は実績なので、その日の室数を予測で置き換えない
    const actuals = dailyData.filter((d) => d.totalRevenue != null || d.soldRooms != null)
    const actualDates = new Set(actuals.map((d) => d.date.toISOString().slice(0, 10)))
    const predictions = recommendations.filter(
      (r) => !actualDates.has(r.date.toISOString().slice(0, 10))
    )

    const sellableOf = await loadSellableRooms(hotelId, hotel.totalRooms, start, new Date(end.getTime() - 86_400_000), tx)
    const projection = computeLandingProjection(
      actuals,
      predictions,
      hotel.totalRooms,
      daysInMonth,
      sellableRoomNights(sellableOf, start, daysInMonth)
    )

    const simulation = await tx.monthlyLandingSimulation.upsert({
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
  }, { timeout: 30_000 })
}
