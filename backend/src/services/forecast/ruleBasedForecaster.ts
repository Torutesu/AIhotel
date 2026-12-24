import { config } from '../../lib/config.js'
import { soldReservationWhere } from '../reservationScope.js'
import { individualDemand } from './individualDemand.js'
import { demandAlertForOccupancy } from '@hotel-revenue-system/shared/pricing'
import type { Prisma } from '@prisma/client'
import { prisma } from '../../lib/prisma.js'
import { loadSellableRooms } from '../capacity.js'
import { NotFoundError } from '../../middlewares/errorHandler.js'
import type { DailyForecast, DemandForecaster, ForecastDemandLevel, ForecastInput } from './types.js'
import {
  OCCUPANCY_ONLY_WEIGHTS,
  applyRankGuardrails,
  resolvePriceBounds,
  blendRanksByStrategy,
  computeAdrRank,
  computeBaseAdr,
  computeGuestsPerRoom,
  computeCompetitorRank,
  computePredictedAdr,
  resolveCompetitorOccupancy,
  roomPriceAt,
  type AdrRecord,
  type CompetitorPriceRecord,
  type PriceBoundRecord,
  type RankGuardrails,
  type RankPrice,
  type StrategyWeights,
} from './strategyWeighting.js'
import { RATIONALE_VERSION, type RationaleV1 } from './rationale.js'
import { DEFAULT_WEEKEND_DAYS, addUtcDays, todayJst } from '../../lib/date.js'
import {
  applyPace,
  isInRanges,
  lastYearSameWeekday,
  leadDaysBetween,
  otbAtLead,
  otbAtLeadForPastDay,
  type BookingCurvePoint,
  type DateRange,
  type PaceInput,
  type PaceResult,
} from './pace.js'
import { buildDayTypeTimeline, weightsForModel } from './dayType.js'
import { patternBlendWeight, type PatternPrediction } from './dayPattern.js'
import { coldStartOccupancy, MIN_OWN_HISTORY_DAYS, type ColdStartResult } from './coldStart.js'
import { loadBudgetStances, modelForStance, monthsBetween } from '../budgetStance.js'
import { loadDayTypeModel } from '../dayTypeService.js'
import { loadDayClassOverrides, weekendPredicate } from '../dayClassService.js'
import { computeEventImpact, computeMarketImpact, type EventImpactRecord, type MarketSignalRecord } from './eventImpact.js'

export { computeEventImpact, type EventImpactRecord }

// ルールベース需要予測（F-DP-05 の前段。将来 ML モデルに差し替え予定）。
// 純粋ロジック（移動平均・閾値マッピング・イベント補正等）はテスト可能な
// 関数として分離し、forecast() はそれらを組み合わせて DB アクセスを行う。
//
// v2 での変更（F-DP-02 の接続 — #76）:
// 推奨ランクを予測稼働率のみから決めるのをやめ、PricingStrategyConfig の重み
// （稼働率 / ADR / 競合）で3観点を加重平均するようにした。需要レベル（A〜E）は
// 「需要の大きさ」を表す指標であり価格戦略とは独立させるため、従来どおり予測
// 稼働率のみから判定する。
//
// v3 での変更（#17）: 競合観点の比較人数・相対ポジション・48時間より古い競合価格の除外、
// ガードレール（ランクの下限・上限、1回の変動幅、ヒステリシス）、推奨を固定する期間、
// 推奨理由（#24 E4）の出力を加えた。
//
// v4 での変更（D-11。IDeaS の運用を参考に）: 前年同曜日と比べた予約の入り方（ブッキングペース）と
// 予約済み室数の下限を予測稼働率に反映し、特殊日（年末年始・台風など）の実績を基準から外し、
// 期間・曜日ごとの価格の幅（下限・上限ランク）を推奨にかけるようにした。
//
// v5 での変更（2026-10 の画面修正 PDF b01）: 日のタイプ（平日A型など。dayType.ts）で日ごとの優先モデル
// （稼働優先・バランス・単価優先）を決め、価格戦略の初期値の重みを稼働寄り・単価寄りに寄せて推奨ランクを合成する。
//
// v6 での変更（D-13。先方の「需要予測手段（案）」をもとに）: 日のタイプを着地の4象限（稼働×単価）で分け、
// 日の背景（区分・曜日・季節・連休の並び・イベント・天気）とマイルストーン別の入り方が近い過去の日（近傍 — dayPattern.ts）の
// 「今から当日までのピックアップ」を今の予約に足した着地を、残日数に応じた割合（90日以内 70%）で予測稼働率に混ぜる。
// 予測 ADR が無い日の日のタイプの単価の側は近傍の ADR で決める。
// 月の予算への向き合い方（budgetStance.ts）で、まだ追える不足のある月は日の優先モデルを1段だけ稼働寄りにし、
// 月初まで30日を切って追っても届かない月は予算を追わない（日のタイプのモデルのまま）。
export const MODEL_VERSION = 'rule-based-v6'
// ガードレールの既定値（設定を保存していないホテル向け。PricingStrategyConfig の列の既定値と揃える — #17）
const DEFAULT_MAX_DAILY_RANK_CHANGE = 3
const DEFAULT_HYSTERESIS_RANKS = 1
const DEFAULT_MAX_RANK = 40 // PriceRank 未設定時のフォールバック（seed と同じ40段階。登録済みならその最大ランクを使う — F-SET-02）
const MOVING_AVERAGE_WINDOW_DAYS = 28
const YEAR_OVER_YEAR_TOLERANCE_DAYS = 3
const FALLBACK_OCCUPANCY = 0.6

// 週末補正（Hotel.weekendDays を参照 — ハードコード禁止）。
// 同曜日移動平均が既に週末パターンを反映しているため控えめな値とする
const WEEKEND_ADJUSTMENT_PT = 0.05

export interface OccupancyRecord {
  date: Date
  occupancy: number
}

/**
 * 直近28日の同曜日の稼働率（中央値）。データがなければ null。
 * asOf（今日）を渡すと、窓の終わりは宿泊日と今日の早いほうになる。先の日でも直近28日の実績を使う
 * （宿泊日の前28日で窓を取ると、実績は今日より前までしか無いので、残21日以上ではサンプルが1日以下になり、台風の1日に引っ張られる）
 */
export function computeMovingAverageBySameWeekday(
  history: OccupancyRecord[],
  targetDate: Date,
  windowDays = MOVING_AVERAGE_WINDOW_DAYS,
  asOf?: Date
): number | null {
  const targetDow = targetDate.getUTCDay()
  const windowEnd = asOf && asOf < targetDate ? asOf : targetDate
  const windowStart = new Date(windowEnd.getTime() - windowDays * 86_400_000)

  const matches = history.filter(
    (h) => h.date >= windowStart && h.date < windowEnd && h.date.getUTCDay() === targetDow
  )
  if (matches.length === 0) return null
  const sorted = matches.map((m) => m.occupancy).sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  // 稼働率は小数なので丸めない中央値
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

/**
 * 前年同時期（±toleranceDays以内で最も近い日）の稼働率。データがなければ null
 */
export function computeYearOverYearOccupancy(
  history: OccupancyRecord[],
  targetDate: Date,
  toleranceDays = YEAR_OVER_YEAR_TOLERANCE_DAYS
): number | null {
  const lastYear = new Date(targetDate)
  lastYear.setUTCFullYear(lastYear.getUTCFullYear() - 1)

  let closest: { diffDays: number; occupancy: number } | null = null
  for (const h of history) {
    const diffDays = Math.abs(h.date.getTime() - lastYear.getTime()) / 86_400_000
    if (diffDays <= toleranceDays && (!closest || diffDays < closest.diffDays)) {
      closest = { diffDays, occupancy: h.occupancy }
    }
  }
  return closest?.occupancy ?? null
}

/**
 * 週末（需要の高い泊）の判定。曜日の一覧（Hotel.weekendDays）か、日付ごとの指定を反映した判定
 * （dayClassService の weekendPredicate。休前日の指定・翌日が休日の指定の泊は週末扱い、平日の指定は週末扱いしない）
 */
export type WeekendSpec = readonly number[] | ((date: Date) => boolean)

/**
 * 週末補正（Hotel.weekendDays 準拠。デフォルト値のハードコード禁止のため呼び出し側で渡す）
 */
export function computeWeekendAdjustment(targetDate: Date, weekendDays: WeekendSpec): number {
  const isWeekend = typeof weekendDays === 'function' ? weekendDays(targetDate) : weekendDays.includes(targetDate.getUTCDay())
  return isWeekend ? WEEKEND_ADJUSTMENT_PT : 0
}

/**
 * 需要レベル5段階（A>0.9, B>0.8, C>0.65, D>0.5, それ以外E）
 */
export function mapOccupancyToDemandLevel(occupancy: number): ForecastDemandLevel {
  return demandAlertForOccupancy(occupancy) ?? 'E'
}

/**
 * 予測稼働率を料金ランク（1〜maxRank）にマップする
 */
export function mapOccupancyToRank(occupancy: number, maxRank = DEFAULT_MAX_RANK): number {
  const rank = Math.round(occupancy * maxRank)
  return Math.min(maxRank, Math.max(1, rank))
}

/**
 * 移動平均・前年同曜日比較・イベント補正・週末補正を合成して予測稼働率を算出する。
 * 移動平均と前年比較の両方があれば 0.7:0.3 で加重平均し、どちらか一方のみなら
 * それを採用、どちらもなければ FALLBACK_OCCUPANCY を基準値とする。
 */
export function computePredictedOccupancy(params: {
  movingAverage: number | null
  yearOverYear: number | null
  eventImpact: number
  weekendAdjustment: number
  fallback?: number
}): number {
  const { movingAverage, yearOverYear, eventImpact, weekendAdjustment, fallback = FALLBACK_OCCUPANCY } = params

  let base: number
  if (movingAverage != null && yearOverYear != null) {
    base = movingAverage * 0.7 + yearOverYear * 0.3
  } else if (movingAverage != null) {
    base = movingAverage
  } else if (yearOverYear != null) {
    base = yearOverYear
  } else {
    base = fallback
  }

  const predicted = base + eventImpact + weekendAdjustment
  return Math.min(1, Math.max(0, Math.round(predicted * 1000) / 1000))
}

/**
 * 予測の確信度（利用できたデータソースが多いほど高い）
 */
export function computeConfidence(params: { movingAverage: number | null; yearOverYear: number | null }): number {
  if (params.movingAverage != null && params.yearOverYear != null) return 0.85
  if (params.movingAverage != null) return 0.7
  if (params.yearOverYear != null) return 0.6
  return 0.4
}

/**
 * 単一日の予測を合成する（DB非依存の純粋ロジック）
 */
export function computeDailyForecastCore(
  targetDate: Date,
  history: OccupancyRecord[],
  events: EventImpactRecord[],
  weekendDays: WeekendSpec,
  maxRank = DEFAULT_MAX_RANK,
  pace?: PaceInput,
  pattern?: PatternInput,
  fallbackOccupancy?: number,
  marketImpact = 0,
  asOf?: Date
): Omit<DailyForecast, 'recommendedPrice' | 'predictedAdr' | 'modelVersion'> & { pace?: PaceResult; pattern?: PatternResult } {
  const movingAverage = computeMovingAverageBySameWeekday(history, targetDate, undefined, asOf)
  const yearOverYear = computeYearOverYearOccupancy(history, targetDate)
  const eventImpact = computeEventImpact(events, targetDate)
  const weekendAdjustment = computeWeekendAdjustment(targetDate, weekendDays)

  const baseOccupancy = computePredictedOccupancy({
    movingAverage,
    yearOverYear,
    eventImpact: eventImpact + marketImpact,
    weekendAdjustment,
    fallback: fallbackOccupancy,
  })
  // ブッキングペースと予約済み室数の下限（D-11）。材料が無い日は何もしない
  const paceResult = pace ? applyPace(baseOccupancy, pace) : undefined
  const afterPace = paceResult?.predicted ?? baseOccupancy
  // 背景と入り方が近い過去の日からの着地（D-13）。予約済みの下限は混ぜた後にもう一度かける
  const patternResult = pattern ? applyPattern(afterPace, pattern, eventImpact, pace) : undefined
  const predictedOccupancy = patternResult?.predicted ?? afterPace
  const baseConfidence = computeConfidence({ movingAverage, yearOverYear })

  return {
    date: targetDate,
    predictedOccupancy,
    demandLevel: mapOccupancyToDemandLevel(predictedOccupancy),
    recommendedRank: mapOccupancyToRank(predictedOccupancy, maxRank),
    confidence: patternResult ? Math.max(baseConfidence, patternResult.confidence) : baseConfidence,
    ...(paceResult && { pace: paceResult }),
    ...(patternResult && { pattern: patternResult }),
  }
}

export interface PatternInput {
  prediction: PatternPrediction
  /** 宿泊日までの残日数 */
  leadDays: number
}

export interface PatternResult {
  predicted: number
  impact: number
  /** 近傍の着地（イベントの補正の後） */
  patternOccupancy: number
  weight: number
  confidence: number
}

/**
 * 近傍の着地を予測稼働率に混ぜる（D-13）。
 * 近傍にイベントのあった日が少ないのにこの日にイベントがあるときは、足りない分だけイベントの補正を近傍の着地に足す
 */
export function applyPattern(base: number, input: PatternInput, eventImpact: number, pace?: PaceInput): PatternResult {
  const { prediction, leadDays } = input
  const weight = patternBlendWeight(leadDays, prediction.spread)
  const patternOccupancy = Math.min(1, prediction.occupancy + (eventImpact > 0 ? eventImpact * (1 - prediction.eventShare) : 0))
  let predicted = base * (1 - weight) + patternOccupancy * weight
  if (pace && pace.totalRooms > 0 && pace.otbRooms != null) predicted = Math.max(predicted, Math.min(1, pace.otbRooms / pace.totalRooms))
  predicted = Math.round(Math.min(1, Math.max(0, predicted)) * 1000) / 1000
  // 近傍が揃っていて散らばりが小さいほど確信度を上げる（最大 0.9）
  const confidence = Math.round(Math.min(0.9, 0.55 + weight * 0.5 - prediction.spread) * 100) / 100
  return {
    predicted,
    impact: Math.round((predicted - base) * 1000) / 1000,
    patternOccupancy: Math.round(patternOccupancy * 1000) / 1000,
    weight,
    confidence,
  }
}

/**
 * 予測に使うデータをまとめて読む。日単位のシミュレーションでモデルを変えて何度も計算するとき、読み込みを1回で済ませるために分けている
 */
async function loadForecastContext(input: Pick<ForecastInput, 'hotelId' | 'startDate' | 'endDate' | 'db'>) {
  const { hotelId, startDate, endDate } = input
  const db: Prisma.TransactionClient | typeof prisma = input.db ?? prisma

  const hotel = await db.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')
  // 週末補正は曜日（Hotel.weekendDays）と、ホテルが日付ごとに指定した休前日・平日・休日で判定する
  const weekendDays: WeekendSpec = weekendPredicate(
    Array.isArray(hotel.weekendDays) ? (hotel.weekendDays as number[]) : [...DEFAULT_WEEKEND_DAYS],
    // 翌日が休日の指定なら前の泊を週末扱いにするので、終わりの翌日まで読む
    await loadDayClassOverrides(hotelId, startDate, addUtcDays(endDate, 1), db)
  )

  // 移動平均(28日) + 前年同曜日比較(365日) の両方を賄えるだけ過去に遡って実績を取得
  const individualOnly = config.DGAP_SETTINGS.some(x => x.hotelId === hotelId && x.tenantId === hotel.tenantId && x.individualPricing)
  const historyWindowStart = addUtcDays(startDate, -400)

  // ブッキングペースの前年同曜日（364日前）まで遡れるよう、予約積上は対象期間の1年前から取る（D-11）
  const lastYearStart = lastYearSameWeekday(startDate)
  const lastYearEnd = lastYearSameWeekday(endDate)

  const today = todayJst()
  const [dailyData, allEvents, priceRanks, strategyConfig, competitorPrices, previous, priceBounds, curve, lastYearDaily, dayTypeModel, budgetStances, marketSignals] =
    await Promise.all([
    db.dailyData.findMany({
      where: {
        hotelId,
        date: { gte: historyWindowStart, lt: startDate },
      },
      select: { date: true, adr: true, soldRooms: true, guests: true },
      orderBy: { date: 'asc' },
    }),
    // 対象期間のイベント（影響度の加算）と、過去の特殊日（基準から外す期間 — D-11）
    db.event.findMany({
      where: {
        hotelId,
        startDate: { lte: endDate },
        OR: [{ endDate: { gte: startDate } }, { excludeFromHistory: true, endDate: { gte: historyWindowStart } }],
      },
      select: { startDate: true, endDate: true, expectedImpact: true, excludeFromHistory: true, type: true },
    }),
    db.priceRank.findMany({
      where: { hotelId, isActive: true },
      orderBy: { rank: 'asc' },
    }),
    db.pricingStrategyConfig.findUnique({ where: { hotelId } }),
    // 対象期間の競合価格。論理削除した競合は含めない（#90）
    db.competitorPriceData.findMany({
      where: {
        competitor: { hotelId, isActive: true }, soldOut: false, tenantId: hotel.tenantId,
        OR: [{ reliability: null }, { reliability: { not: 'low' } }],
        date: { gte: startDate, lte: endDate },
      },
      select: { date: true, price1P: true, price2P: true, observedAt: true, updatedAt: true },
    }),
    // 前回の推奨（ガードレールの基準 — #17）
    db.aiPriceRecommendation.findMany({
      where: { hotelId, roomTypeId: null, date: { gte: startDate, lte: endDate } },
      select: { date: true, recommendedRank: true, modelVersion: true },
    }),
    // 期間・曜日ごとの価格の幅（D-11）
    db.priceBoundPeriod.findMany({
      where: { hotelId, startDate: { lte: endDate }, endDate: { gte: startDate } },
      select: { startDate: true, endDate: true, weekdays: true, minRank: true, maxRank: true, createdAt: true },
    }),
    // 予約積上（今年の対象期間と、前年同曜日 — D-11）
    db.bookingCurveData.findMany({
      where: {
        hotelId,
        OR: [
          { stayDate: { gte: startDate, lte: endDate } },
          { stayDate: { gte: lastYearStart, lte: lastYearEnd } },
        ],
      },
      select: { stayDate: true, daysBefore: true, roomsBooked: true },
    }),
    // 前年同曜日の最終の販売室数（D-11）
    db.dailyData.findMany({
      where: { hotelId, date: { gte: lastYearStart, lte: lastYearEnd } },
      select: { date: true, soldRooms: true },
    }),
    // 日のタイプ（日のモデル — 2026-10）。型ごとの優先モデル（稼働・バランス・単価）で重みを寄せる
    loadDayTypeModel(hotelId, today, db),
    // 月の予算への向き合い方（D-13）
    loadBudgetStances(hotelId, monthsBetween(startDate, endDate), today, db),
    // 市場の動き（D-13）
    db.marketSignal.findMany({
      where: { hotelId, periodStart: { lte: endDate }, periodEnd: { gte: startDate } },
      select: { periodStart: true, periodEnd: true, direction: true, magnitude: true },
    }),
  ])

  const events = allEvents.filter((e) => e.endDate >= startDate)
  // 特殊日の実績は、同曜日平均・前年比較・ペースの基準に使わない（D-11）
  const specialDays: DateRange[] = allEvents.filter((e) => e.excludeFromHistory)
  const curveByStayDate = new Map<number, BookingCurvePoint[]>()
  for (const point of curve) {
    const key = point.stayDate.getTime()
    curveByStayDate.set(key, [...(curveByStayDate.get(key) ?? []), point])
  }
  const lastYearSoldByDate = new Map(
    lastYearDaily.filter((d) => d.soldRooms != null).map((d) => [d.date.getTime(), d.soldRooms as number])
  )

  const usualDays = dailyData.filter((d) => !isInRanges(d.date, specialDays))
  // AI の予測稼働率は客室数を分母にする（はいむるぶし導入計画 P1-10）。
  // DailyData.occupancy は販売可能室数を分母にする表示用の実績なので、販売停止のあった日を
  // そのまま予測へ入れると室数の単位がずれる。予測の入力は販売室数から客室数ベースへ戻す
  const history: OccupancyRecord[] = usualDays
    .filter((d): d is typeof d & { soldRooms: number } => d.soldRooms != null)
    .map((d) => ({ date: d.date, occupancy: Math.min(1, d.soldRooms / hotel.totalRooms) }))

  const adrHistory: AdrRecord[] = usualDays
    .filter((d): d is typeof d & { adr: number } => d.adr != null)
    .map((d) => ({ date: d.date, adr: d.adr }))

  // 競合と自館を同じ人数の料金で比べる（#17）
  const competitorOccupancy = resolveCompetitorOccupancy(strategyConfig?.competitorOccupancy, hotel.hotelType)
  const competitorHistory: CompetitorPriceRecord[] = competitorPrices.flatMap((c) => {
    const price = competitorOccupancy === 2 ? c.price2P : c.price1P
    return price == null || price <= 0 ? [] : [{ date: c.date, price, observedAt: c.observedAt ?? c.updatedAt }]
  })

  const maxRank = priceRanks.length > 0 ? Math.max(...priceRanks.map((r) => r.rank)) : DEFAULT_MAX_RANK
  const priceByRank = new Map(priceRanks.map((r) => [r.rank, r.price1P]))
  // 実績ADR（1室あたり）と比べるランクの料金。直近の平均利用人数で見る。人数の実績が無ければ競合比較と同じ人数を使う
  const guestsPerRoom = computeGuestsPerRoom(usualDays, today) ?? competitorOccupancy
  const adrRankPrices: RankPrice[] = priceRanks.map((r) => ({ rank: r.rank, price: roomPriceAt(r, guestsPerRoom) }))
  const competitorRankPrices: RankPrice[] =
    priceRanks.map((r) => ({ rank: r.rank, price: competitorOccupancy === 2 ? r.price2P : r.price1P }))
  const previousRankByDate = new Map(
    previous.filter((p) => p.recommendedRank != null).map((p) => [p.date.getTime(), p.recommendedRank as number])
  )

  // 戦略設定が無いホテルの初期値の重みは稼働率のみ。日のタイプによる寄せは設定画面の初期値（寄せる）と同じく行う
  const weights: StrategyWeights = strategyConfig
    ? {
        weightOccupancy: strategyConfig.weightOccupancy,
        weightAdr: strategyConfig.weightAdr,
        weightCompetitor: strategyConfig.weightCompetitor,
      }
    : OCCUPANCY_ONLY_WEIGHTS
  const baseGuardrails: RankGuardrails = {
    minRank: strategyConfig?.minRank ?? null,
    maxRank: strategyConfig?.maxRank ?? null,
    maxDailyRankChange: strategyConfig ? strategyConfig.maxDailyRankChange : DEFAULT_MAX_DAILY_RANK_CHANGE,
    hysteresisRanks: strategyConfig?.hysteresisRanks ?? DEFAULT_HYSTERESIS_RANKS,
  }
  const individual = individualOnly ? individualDemand(await db.reservation.findMany({
    where: {
      tenantId: hotel.tenantId, hotelId, ...soldReservationWhere(hotel.compCountsAsSold),
      segment: 'INDIVIDUAL', individualConfirmed: true, noShow: false,
      checkInDate: { gt: addUtcDays(historyWindowStart, -60), lte: endDate }, bookedDate: { lte: today },
    },
    select: { checkInDate: true, bookedDate: true, cancelledDate: true, noShow: true,
      nights: true, rooms: true, guests: true, revenue: true, segment: true, individualConfirmed: true },
  }), startDate, endDate, today, hotel.totalRooms) : null
  // Group-heavy days must not change the occupancy used to map individual ADR to a rank.
  const individualGuests = individual
    ? computeGuestsPerRoom(individual.partyHistory.filter(d => !isInRanges(d.date, specialDays)), today) ?? competitorOccupancy
    : null
  const individualRankPrices = individualGuests == null ? adrRankPrices
    : priceRanks.map(r => ({ rank: r.rank, price: roomPriceAt(r, individualGuests) }))
  const bounds: PriceBoundRecord[] = priceBounds
  const now = new Date()

  return {
    individual,
    individualRankPrices,
    individualPrevious: new Map(previous.filter(p => p.modelVersion === MODEL_VERSION + '-individual' && p.recommendedRank != null)
      .map(p => [+p.date, p.recommendedRank as number])),
    startDate,
    endDate,
    today,
    now,
    hotel,
    weekendDays,
    events,
    specialDays,
    curveByStayDate,
    lastYearSoldByDate,
    history,
    adrHistory,
    competitorOccupancy,
    competitorHistory,
    maxRank,
    priceByRank,
    adrRankPrices,
    competitorRankPrices,
    previousRankByDate,
    strategyConfig,
    weights,
    baseGuardrails,
    bounds,
    dayTypeModel,
    budgetStances,
    marketSignals: marketSignals as MarketSignalRecord[],
    // 販売可能室数（故障・休館を除く — P1-3）。予測の室数はこれを超えない
    sellableOf: await loadSellableRooms(hotelId, hotel.totalRooms, startDate, endDate, db),
  }
}

type ForecastContext = Awaited<ReturnType<typeof loadForecastContext>>

/** 読んだデータから日ごとの予測と推奨を出す（DB を読まない）。modelOverride は試算用の優先モデル */
function computeForecasts(ctx: ForecastContext, modelOverride?: ForecastInput['modelOverride']): DailyForecast[] {
  const {
    startDate,
    endDate,
    today,
    now,
    hotel,
    weekendDays,
    events,
    specialDays,
    curveByStayDate,
    lastYearSoldByDate,
    history,
    adrHistory,
    competitorOccupancy,
    competitorHistory,
    maxRank,
    priceByRank,
    adrRankPrices,
    competitorRankPrices,
    previousRankByDate,
    strategyConfig,
    weights,
    baseGuardrails,
    bounds,
    dayTypeModel,
    budgetStances,
    marketSignals,
    sellableOf,
  } = ctx
  const totalDays = Math.round((endDate.getTime() - startDate.getTime()) / 86_400_000) + 1
  const results: DailyForecast[] = []
  for (let i = 0; i < totalDays; i++) {
    const date = addUtcDays(startDate, i)
    const lastYearDate = lastYearSameWeekday(date)
    const leadDays = leadDaysBetween(today, date)
    const lastYearIsSpecial = isInRanges(lastYearDate, specialDays)
    const pace: PaceInput | undefined =
      leadDays >= 0
        ? {
            leadDays,
            otbRooms: otbAtLead(curveByStayDate.get(date.getTime()) ?? [], leadDays),
            // 前年同曜日が特殊日なら比べない（予約済みの下限だけかける）
            lastYearOtbRooms: lastYearIsSpecial
              ? null
              : otbAtLeadForPastDay(curveByStayDate.get(lastYearDate.getTime()) ?? [], leadDays),
            lastYearFinalRooms: lastYearIsSpecial ? null : (lastYearSoldByDate.get(lastYearDate.getTime()) ?? null),
            totalRooms: hotel.totalRooms,
          }
        : undefined
    const prediction =
      leadDays >= 0
        ? dayTypeModel.predict({
            date,
            lead: leadDays,
            otbRooms: pace?.otbRooms ?? null,
            points: curveByStayDate.get(date.getTime()) ?? [],
          })
        : null
    const market = computeMarketImpact(marketSignals, date)
    const coldStart =
      history.length < MIN_OWN_HISTORY_DAYS
        ? coldStartOccupancy({ hotelType: hotel.hotelType, lead: leadDays, otbRooms: pace?.otbRooms ?? null, totalRooms: hotel.totalRooms })
        : null
    const { pace: paceResult, pattern: patternResult, ...core } = computeDailyForecastCore(
      date,
      history,
      events,
      weekendDays,
      maxRank,
      pace,
      prediction ? { prediction, leadDays } : undefined,
      coldStart?.occupancy,
      market.impact,
      today
    )
    // 止めている部屋の分は売れない。予測稼働率（客室数に対する割合）を販売可能室数の割合で頭打ちにする。
    // 需要レベル・推奨ランクは需要の強さなので変えない（部屋が減っても需要は減らない）
    const capacityShare = hotel.totalRooms > 0 ? sellableOf(date) / hotel.totalRooms : 1
    if (core.predictedOccupancy > capacityShare) core.predictedOccupancy = Math.round(capacityShare * 1000) / 1000

    // 日のタイプで優先モデルを決め、初期値の重みを稼働寄り・単価寄りに寄せる（予約が進んで型が変わればモデルも変わる）
    const dayType = buildDayTypeTimeline({
      stayDate: date,
      today,
      totalRooms: hotel.totalRooms,
      types: dayTypeModel.typesFor(date),
      points: curveByStayDate.get(date.getTime()) ?? [],
      actualSoldRooms: null,
      predictedOccupancy: core.predictedOccupancy,
      predictedAdr: prediction?.adr ?? null,
    }).current
    // 「日のタイプに合わせて重みを寄せる」を切ったホテルは、試算でモデルを指定したとき以外は初期値の重みのまま
    const stance = budgetStances.get(`${date.getUTCFullYear()}-${date.getUTCMonth() + 1}`) ?? null
    const typeModel = strategyConfig?.dayModelAdjust ?? true ? (dayType?.model ?? null) : null
    const dayModel = modelOverride ?? modelForStance(typeModel, stance?.stance)
    const dayWeights = weightsForModel(weights, dayModel)

    const baseAdr = computeBaseAdr(adrHistory, date, undefined, today)
    const adrRank = computeAdrRank(adrHistory, date, adrRankPrices, undefined, today)
    const competitor = computeCompetitorRank(competitorHistory, date, competitorRankPrices, {
      offsetPct: strategyConfig?.competitorOffsetPct ?? 0,
      now,
    })

    const blended = blendRanksByStrategy({
      occupancyRank: core.recommendedRank ?? 1,
      adrRank,
      competitorRank: competitor.rank,
      weights: dayWeights,
      maxRank,
    })
    const guarded = applyRankGuardrails({
      rank: blended.rank,
      previousRank: previousRankByDate.get(date.getTime()) ?? null,
      guardrails: { ...baseGuardrails, ...resolvePriceBounds(bounds, date, baseGuardrails) },
      maxRank,
    })

    // Keep the demand forecast even when the active price table has no matching step.
    // A missing step cannot be priced or approved.
    const hasRank = sellableOf(date) > 0 && (pace?.otbRooms ?? 0) <= sellableOf(date) &&
      (priceByRank.get(guarded.rank) ?? 0) > 0
    results.push({
      ...core,
      recommendedRank: hasRank ? guarded.rank : null,
      recommendedPrice: hasRank ? priceByRank.get(guarded.rank) ?? null : null,
      // 予測ADRは着地シミュレーション（F-DP-04）とダッシュボードの予測ADR系列の元になる。
      // 書き込まないと再計算のたびに消え、着地が1名料金ベースで過小になっていた（#77）。
      // ADR の実績がまだ無いホテルは、平均利用人数で見た推奨ランクの料金を使う
      predictedAdr: hasRank
        ? computePredictedAdr({ baseAdr, recommendedRank: guarded.rank, ranks: adrRankPrices })
          ?? adrRankPrices.find((r) => r.rank === guarded.rank)?.price ?? null
        : baseAdr,
      modelVersion: MODEL_VERSION,
      rationale: buildRationale({
        hasRank,
        date,
        core,
        blended,
        guarded,
        weights: dayWeights,
        baseAdr,
        adrRank,
        competitor,
        competitorOccupancy,
        offsetPct: strategyConfig?.competitorOffsetPct ?? 0,
        events,
        weekendDays,
        pace,
        paceResult,
        prediction,
        patternResult,
        coldStart,
        market,
        dayType: dayType || modelOverride ? { name: dayType?.name ?? null, model: dayModel } : undefined,
        budget: stance && !modelOverride ? { stance: stance.stance, gap: stance.gap } : undefined,
      }),
    })
  }
  return results
}

// Keep the hotel-wide occupancy forecast. Recompute only the recommendations
// from confirmed individual reservations, excluding mixed models and prior ranks.
function withIndividualPricing(ctx: ForecastContext, model?: ForecastInput['modelOverride']) {
  const all = computeForecasts(ctx, model)
  const demand = ctx.individual
  if (!demand) return all
  const history = demand.history.filter(d => !isInRanges(d.date, ctx.specialDays))
  const recommendations = computeForecasts({
    ...ctx, ...demand, history, adrRankPrices: ctx.individualRankPrices,
    adrHistory: demand.adrHistory.filter(d => !isInRanges(d.date, ctx.specialDays)),
    dayTypeModel: { ...ctx.dayTypeModel, typesFor: () => [], predict: () => null },
    budgetStances: new Map(), previousRankByDate: ctx.individualPrevious,
  }, model)
  return all.map((day, index) => {
    const rec = recommendations[index]
    const supported = demand.supported.has(+day.date) || history.length >= MIN_OWN_HISTORY_DAYS
    const modelVersion = MODEL_VERSION + '-individual'
    return { ...day, modelVersion,
      recommendedRank: supported ? rec.recommendedRank : null,
      recommendedPrice: supported ? rec.recommendedPrice : null,
      rationale: supported && rec.rationale ? { ...rec.rationale, modelVersion } : undefined }
  })
}

export interface RuleBasedForecaster extends DemandForecaster {
  /**
   * 日単位のシミュレーション用（保存しない — 2026-10）: データを1回だけ読み、指定した優先モデルごとに予測と推奨を出す。
   * undefined は日のタイプで決まるモデル（ふだんの推奨）。結果は models と同じ順
   */
  forecastByModels(
    input: Pick<ForecastInput, 'hotelId' | 'startDate' | 'endDate'>,
    models: Array<ForecastInput['modelOverride']>
  ): Promise<DailyForecast[][]>
}

export const ruleBasedForecaster: RuleBasedForecaster = {
  name: MODEL_VERSION,

  async forecast(input: ForecastInput): Promise<DailyForecast[]> {
    return withIndividualPricing(await loadForecastContext(input), input.modelOverride)
  },

  async forecastByModels(input, models) {
    const ctx = await loadForecastContext(input)
    return models.map((model) => withIndividualPricing(ctx, model))
  },
}

/** 推奨理由（#24 E4）を組み立てる。計算の途中結果を捨てずに残すだけで、値は変えない */
function buildRationale(params: {
  hasRank: boolean
  date: Date
  core: ReturnType<typeof computeDailyForecastCore>
  blended: ReturnType<typeof blendRanksByStrategy>
  guarded: ReturnType<typeof applyRankGuardrails>
  weights: StrategyWeights
  baseAdr: number | null
  adrRank: number | null
  competitor: ReturnType<typeof computeCompetitorRank>
  competitorOccupancy: 1 | 2
  offsetPct: number
  events: EventImpactRecord[]
  weekendDays: WeekendSpec
  pace?: PaceInput
  paceResult?: PaceResult
  prediction?: PatternPrediction | null
  patternResult?: PatternResult
  coldStart?: ColdStartResult | null
  market?: { impact: number; count: number }
  dayType?: RationaleV1['dayType']
  budget?: RationaleV1['budget']
}): RationaleV1 {
  const { blended, weights, competitor } = params
  const factors: RationaleV1['factors'] = [
    {
      key: 'occupancy',
      rank: blended.components.occupancy,
      weight: blended.effectiveWeights.weightOccupancy,
      input: { predictedOccupancy: params.core.predictedOccupancy },
    },
  ]
  const excluded: RationaleV1['excluded'] = []

  if (blended.components.adr != null) {
    factors.push({
      key: 'adr',
      rank: blended.components.adr,
      weight: blended.effectiveWeights.weightAdr,
      input: { baseAdr: params.baseAdr == null ? null : Math.round(params.baseAdr), windowDays: 28 },
    })
  } else {
    excluded.push({ key: 'adr', reason: weights.weightAdr === 0 ? 'zero_weight' : 'no_data' })
  }

  if (blended.components.competitor != null) {
    factors.push({
      key: 'competitor',
      rank: blended.components.competitor,
      weight: blended.effectiveWeights.weightCompetitor,
      input: {
        median: competitor.median == null ? null : Math.round(competitor.median),
        count: competitor.count,
        occupancy: params.competitorOccupancy,
        offsetPct: params.offsetPct,
        observedAt: competitor.observedAt?.toISOString() ?? null,
      },
    })
  } else {
    excluded.push({
      key: 'competitor',
      reason: weights.weightCompetitor === 0 ? 'zero_weight' : (competitor.excluded ?? 'no_data'),
    })
  }

  const adjustments: RationaleV1['adjustments'] = []
  const eventImpact = computeEventImpact(params.events, params.date)
  if (eventImpact !== 0) adjustments.push({ key: 'event', impact: eventImpact })
  const weekendImpact = computeWeekendAdjustment(params.date, params.weekendDays)
  if (weekendImpact !== 0) adjustments.push({ key: 'weekend', impact: weekendImpact })
  const { pace, paceResult } = params
  if (pace && paceResult && paceResult.impact !== 0) {
    adjustments.push({
      key: paceResult.otbFloorApplied ? 'otbFloor' : 'pace',
      impact: paceResult.impact,
      input: {
        leadDays: pace.leadDays,
        otbRooms: pace.otbRooms,
        lastYearOtbRooms: pace.lastYearOtbRooms,
        lastYearFinalRooms: pace.lastYearFinalRooms,
        ratio: paceResult.ratio,
        paceOccupancy: paceResult.paceOccupancy,
        weight: paceResult.weight,
      },
    })
  }
  if (params.market && params.market.impact !== 0) {
    adjustments.push({ key: 'market', impact: params.market.impact, input: { signals: params.market.count } })
  }
  if (params.coldStart) {
    adjustments.push({
      key: 'coldStart',
      impact: Math.round((params.coldStart.occupancy - FALLBACK_OCCUPANCY) * 1000) / 1000,
      input: { method: params.coldStart.method, share: params.coldStart.share, baseOccupancy: params.coldStart.occupancy },
    })
  }
  const { prediction, patternResult } = params
  if (prediction && patternResult && patternResult.impact !== 0) {
    adjustments.push({
      key: 'pattern',
      impact: patternResult.impact,
      input: {
        neighbors: prediction.neighbors,
        patternOccupancy: patternResult.patternOccupancy,
        pickupRooms: prediction.pickupRooms,
        spread: prediction.spread,
        weight: patternResult.weight,
        paceCluster: prediction.paceCluster,
      },
    })
  }

  return {
    version: RATIONALE_VERSION,
    modelVersion: MODEL_VERSION,
    recommendedRank: params.hasRank ? params.guarded.rank : null,
    factors: params.hasRank ? factors : [],
    adjustments,
    excluded,
    guardrails: params.hasRank ? params.guarded.applied : [],
    ...(params.dayType ? { dayType: params.dayType } : {}),
    ...(params.budget ? { budget: params.budget } : {}),
  }
}
