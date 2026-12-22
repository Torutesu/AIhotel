import { prisma } from '../../lib/prisma.js'
import { config } from '../../lib/config.js'
import { NotFoundError } from '../../middlewares/errorHandler.js'
import { Prisma, type DemandLevel } from '@prisma/client'
import type { DailyForecast, DemandForecaster } from './types.js'
import { ruleBasedForecaster } from './ruleBasedForecaster.js'
import { addUtcDays, dateOnly, todayJst } from '../../lib/date.js'

// 需要予測の再計算・DB反映（F-DP-05）。
// F-DP-03（AI予測値へのリセット）のバックエンドとしても機能する:
// 手動で価格ランクを編集した後でも、このサービスを呼べば AiPriceRecommendation が
// 最新のルールベース予測で上書きされ、AI推奨値に戻せる。

const DEFAULT_FORECAST_DAYS = 90

/**
 * 着地見込みを計算する最後の月（当月 + DAILY_JOB_MONTHS_AHEAD）の月末。90日より短くはしない。
 * 90日で切ると最後の月が途中までしか予測されず、月間の予算と比べて「予算未達」と誤って判定される
 */
export function landingHorizonEnd(today: Date, monthsAhead = config.DAILY_JOB_MONTHS_AHEAD): Date {
  const lastMonthEnd = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + monthsAhead + 1, 0))
  const minimum = addUtcDays(today, DEFAULT_FORECAST_DAYS)
  return lastMonthEnd > minimum ? lastMonthEnd : minimum
}

/**
 * ホテル全体（roomTypeId=null）の AiPriceRecommendation を期間まとめて書き換える。
 *
 * 旧実装は1日につき findFirst + create/update の2クエリを直列に発行していたため、
 * 90日で 180 往復していた。deleteMany + createMany の2クエリをトランザクションに
 * まとめる（C-3）。
 *
 * @@unique([hotelId, date, roomTypeId]) は roomTypeId が NULL の場合、
 * SQL の仕様上 NULL 同士は等しいとみなされないため upsert が使えない
 * （Prisma が "Argument roomTypeId must not be null" で拒否する）。
 * 対象期間を一度消してから入れ直す。並行実行はホテル単位の advisory lock で直列化し、
 * NULL 同士の重複そのものは C-4 のマイグレーションで追加した部分ユニーク索引が防ぐ。
 */
async function replaceHotelWideRecommendations(
  tx: Prisma.TransactionClient,
  hotelId: string,
  tenantId: string,
  start: Date,
  end: Date,
  allForecasts: DailyForecast[]
): Promise<{ count: number; lockedDays: number }> {
  if (allForecasts.length === 0) return { count: 0, lockedDays: 0 }

  const computedAt = new Date()

  // 固定期間の登録も同じ鍵を使うので、登録と並行した再計算が登録済みの期間を
  // 古い判定で上書きしないよう、書き込みの直前に読み直す
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('forecast-replace'), hashtext(${hotelId}))`
  const locks = await tx.pricingLockPeriod.findMany({
    where: { hotelId, startDate: { lte: end }, endDate: { gte: start } },
    select: { startDate: true, endDate: true },
  })
  const isLocked = (date: Date) => locks.some((l) => l.startDate <= date && date <= l.endDate)
  const lockedDates = allForecasts.filter((f) => isLocked(f.date)).map((f) => f.date)
  const forecasts = allForecasts.filter((f) => !isLocked(f.date))

  await tx.aiPriceRecommendation.deleteMany({
    // 固定期間（#17）の日は消さない＝前回の推奨を残す
    where: { hotelId, roomTypeId: null, date: { gte: start, lte: end, notIn: lockedDates } },
  })
  if (forecasts.length > 0) {
    await tx.aiPriceRecommendation.createMany({
      data: forecasts.map((forecast) => ({
        hotelId,
        tenantId,
        roomTypeId: null,
        date: forecast.date,
        predictedOccupancy: forecast.predictedOccupancy,
        predictedAdr: forecast.predictedAdr,
        recommendedRank: forecast.recommendedRank,
        recommendedPrice: forecast.recommendedPrice,
        demandLevel: forecast.demandLevel as DemandLevel,
        confidence: forecast.confidence,
        modelVersion: forecast.modelVersion,
        rationale: forecast.rationale ? (forecast.rationale as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
        computedAt,
      })),
    })
  }
  return { count: forecasts.length, lockedDays: lockedDates.length }
}

export interface RecomputeForecastResult {
  count: number
  /** 固定期間（#17）のため更新しなかった日数 */
  lockedDays: number
  modelVersion: string
  tenantId: string
  startDate: string
  endDate: string
}

/**
 * 需要予測を再計算し AiPriceRecommendation に反映する。
 * @param forecaster 差し替え可能な予測実装（デフォルトはルールベース）
 */
export async function recomputeForecastService(
  hotelId: string,
  startDate?: Date,
  endDate?: Date,
  forecaster: DemandForecaster = ruleBasedForecaster
): Promise<RecomputeForecastResult> {
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, isActive: true } })
  if (!hotel) throw new NotFoundError('ホテル')

  const start = startDate ? dateOnly(startDate) : todayJst()
  const end = dateOnly(endDate ?? addUtcDays(start, DEFAULT_FORECAST_DAYS))

  return prisma.$transaction(async (tx) => {
    // 予測の読み込みから入れ替えまでをホテル単位で直列化する。書き込みだけを直列化すると、
    // 古い入力で計算を始めた再計算が、新しい入力で終わった再計算をあとから上書きできる。
    // forecast-replace とは別の鍵にし、固定期間の登録が長い予測計算の終わりを待たないようにする
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('forecast-recompute'), hashtext(${hotelId}))`
    const allForecasts = await forecaster.forecast({ hotelId, startDate: start, endDate: end, db: tx })
    const written = await replaceHotelWideRecommendations(tx, hotelId, hotel.tenantId, start, end, allForecasts)

    return {
      count: written.count,
      lockedDays: written.lockedDays,
      modelVersion: forecaster.name,
      tenantId: hotel.tenantId,
      startDate: start.toISOString().slice(0, 10),
      endDate: end.toISOString().slice(0, 10),
    }
  }, { timeout: 60_000 })
}
