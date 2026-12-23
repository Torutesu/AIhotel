import { logger } from '../utils/logger.js'
import { todayJst } from '../lib/date.js'
import { listActiveHotelsForJobService } from '../services/hotelsService.js'
import { disconnectDatabase } from '../services/healthService.js'
import { createKpiSnapshotService } from '../services/dashboardService.js'
import { recomputeSimulationService } from '../services/pricingService.js'
import { landingHorizonEnd, recomputeForecastService } from '../services/forecast/forecastService.js'
import { purgeExpiredRefreshTokensService } from '../services/authService.js'
import { purgeExpiredTrialsService } from '../services/trialsService.js'
import { purgeOldAuditLogsService } from '../services/auditService.js'
import { purgeOldUsageEventsService } from '../services/usageService.js'
import { purgeOldIntegrationRunsService } from '../services/integrationRunService.js'
import { purgeOldIntegrationAlertsService } from '../services/integrationRunService.js'
import { evaluateAlertsService } from '../services/alertRulesService.js'
import { checkDataFreshnessService } from '../services/dataFreshnessService.js'
import { purgeOldCompetitorFetchRunsService, purgeOldCompetitorRateObservationsService } from '../services/competitorRates/fetchService.js'
import { config } from '../lib/config.js'
import { loadStoredHolidays } from '../services/externalSignals/holidays.js'
import { createAgentClient } from '../services/externalSignals/agent/collect.js'
import { generateAiCommentsForHotel } from '../services/aiComments/generate.js'
import { generateAnalysisInsightsForHotel } from '../services/aiComments/analysis.js'
import { runWithScheduledJobLock } from '../services/scheduledJobLockService.js'

// 日次バッチ（N-5）。開発時は `pnpm --filter backend job:daily`、
// 本番コンテナ（devDependencies を含まない）では `node dist/jobs/daily.js` で実行する。
//
// cron / スケジュールタスクから1日1回呼ばれることを想定した入口で、
// 有効な全ホテルに対して以下を順に実行する:
//   1. 需要予測の再計算（AiPriceRecommendation）
//   2. 月間着地シミュレーションの再計算（MonthlyLandingSimulation）。当月＋先 DAILY_JOB_MONTHS_AHEAD か月
//   3. 当日時点の KPI スナップショット（KpiSnapshot — 月初比較・日付比較の比較元）。当月のみ
//      （スナップショットは実績から作るため、先の月は常に空になる）
//   4. アラートの自動生成と解決（#83）。着地予測と需要予測を使う
//   5. AI 解説の生成（D-13。ANTHROPIC_API_KEY を設定したときだけ）。1〜4 の結果を材料にするので最後に行う。ダッシュボード・価格・外部需要の解説と、
//      分析タブのインサイト（当月の集計から — aiComments/analysis.ts）を別々の呼び出しで作る。
//      失敗してもホテルの日次処理は失敗にしない（前日の解説が残る）
// 最後にテナント横断の後始末として、期限切れリフレッシュトークン（#49-4）と、期限から30日たったトライアルを削除する。
//
// 順序に意味がある: 着地シミュレーションは AI 予測を使うため、予測を先に更新する。
// いずれも冪等なので、同じ日に複数回実行しても行は増えない。
//
// 1ホテルの失敗で全体を止めない（1テナントの不整合が他テナントの更新を
// 巻き添えにしないため）。失敗はホテル単位で記録し、最後に件数を集計して
// 1件でも失敗していれば終了コード 1 で終わる（cron 側で検知できるようにする）。

interface HotelJobResult {
  hotelId: string
  hotelName: string
  forecastCount?: number
  simulationActualDays?: number
  alerts?: { created: number; updated: number; resolved: number }
  /** データが古いときの理由（P2-1）。予測・着地は最後に届いた値で計算している */
  staleData?: string[]
  error?: string
}

export async function runDailyJob(): Promise<{ succeeded: number; failed: number }> {
  const startedAt = Date.now()
  const today = todayJst()
  const year = today.getUTCFullYear()
  const month = today.getUTCMonth() + 1

  // 当月から先 DAILY_JOB_MONTHS_AHEAD か月（#83）。翌月以降の着地予測と予算未達アラートを溜める
  const months = Array.from({ length: config.DAILY_JOB_MONTHS_AHEAD + 1 }, (_, i) => {
    const offset = month - 1 + i
    return { year: year + Math.floor(offset / 12), month: (offset % 12) + 1 }
  })

  await loadStoredHolidays()
  const hotels = await listActiveHotelsForJobService()
  logger.info(
    { hotels: hotels.length, targetYear: year, targetMonth: month, monthsAhead: config.DAILY_JOB_MONTHS_AHEAD },
    '日次バッチを開始します'
  )

  const results: HotelJobResult[] = []
  const aiClient = createAgentClient()
  let aiCommentFailures = 0

  for (const hotel of hotels) {
    try {
      // 予約・実績が止まっていないか（P2-1）。古ければダッシュボードにアラートを出し、計算は最後に届いた値で続ける。
      // 確かめに失敗しても予測は止めない
      let staleData: string[] | undefined
      try {
        const freshness = await checkDataFreshnessService(hotel.id, today)
        if (freshness.reasons.length > 0) {
          staleData = freshness.reasons
          logger.warn({ hotelId: hotel.id, freshness }, `${hotel.name}: データが古くなっています`)
        }
      } catch (error) {
        logger.error({ err: error, hotelId: hotel.id }, `${hotel.name}: データの古さを確かめられませんでした`)
      }
      const forecast = await recomputeForecastService(hotel.id, today, landingHorizonEnd(today))
      let simulation: Awaited<ReturnType<typeof recomputeSimulationService>> | null = null
      for (const target of months) {
        const result = await recomputeSimulationService(hotel.id, target.year, target.month)
        if (target.year === year && target.month === month) simulation = result
      }
      await createKpiSnapshotService(hotel.id, year, month)
      const alerts = await evaluateAlertsService(hotel.id, months, today)

      results.push({
        hotelId: hotel.id,
        hotelName: hotel.name,
        forecastCount: forecast.count,
        simulationActualDays: simulation?.actualDays,
        alerts,
        staleData,
      })
      logger.info(
        {
          hotelId: hotel.id,
          forecastCount: forecast.count,
          simulationActualDays: simulation?.actualDays,
          simulationPredictedDays: simulation?.predictedDays,
          alerts,
        },
        `${hotel.name}: 予測・着地・スナップショット・アラートを更新しました`
      )
      if (aiClient) {
        try {
          await generateAiCommentsForHotel(aiClient, hotel.id, today)
        } catch (error) {
          aiCommentFailures++
          logger.error({ err: error, hotelId: hotel.id }, `${hotel.name}: AI 解説を作れませんでした（前日の解説が残ります）`)
        }
        // 分析タブのインサイト（当月）。上とは別の呼び出しなので、片方の失敗がもう片方を止めない
        try {
          await generateAnalysisInsightsForHotel(aiClient, hotel.id, today)
        } catch (error) {
          aiCommentFailures++
          logger.error({ err: error, hotelId: hotel.id }, `${hotel.name}: 分析インサイトを作れませんでした（前日のインサイトが残ります）`)
        }
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      results.push({ hotelId: hotel.id, hotelName: hotel.name, error: message })
      logger.error({ err: error, hotelId: hotel.id }, `${hotel.name}: 日次バッチに失敗しました`)
    }
  }

  // 期限切れリフレッシュトークンの掃除（#49-4）。ホテル単位の処理とは独立しているため、
  // 個々のホテルが失敗しても必ず実行する。ここでの失敗はバッチ全体を落とさない。
  let purgedRefreshTokens = 0
  try {
    purgedRefreshTokens = (await purgeExpiredRefreshTokensService()).deleted
  } catch (error) {
    logger.error({ err: error }, '期限切れリフレッシュトークンの削除に失敗しました')
  }

  // 競合価格の生の観測値は30日、実行の記録は400日で消す。実行記録の削除で残っている観測値の runId を
  // 書き換えなくて済むよう、先に観測値を消す
  let purgedCompetitorRateObservations = 0
  try {
    if (!config.isProduction || config.ENABLE_ADDITIONAL_RETENTION === 'true') purgedCompetitorRateObservations = (await purgeOldCompetitorRateObservationsService()).deleted
  } catch (error) {
    logger.error({ err: error }, '保持期間を過ぎた競合価格の観測値の削除に失敗しました')
  }
  let purgedCompetitorFetchRuns = 0
  try {
    if (!config.isProduction || config.ENABLE_ADDITIONAL_RETENTION === 'true') purgedCompetitorFetchRuns = (await purgeOldCompetitorFetchRunsService()).deleted
  } catch (error) {
    logger.error({ err: error }, '保持期間を過ぎた競合価格取得の記録の削除に失敗しました')
  }

  // 期限から30日たったトライアル（デモ）のテナントを削除する
  let purgedTrials = 0
  try {
    purgedTrials = (await purgeExpiredTrialsService()).deleted
  } catch (error) {
    logger.error({ err: error }, '期限切れトライアルの削除に失敗しました')
  }

  // 保持期間を過ぎた監査ログの削除（AUDIT_LOG_RETENTION_DAYS を設定したときだけ — #49-5）
  let purgedAuditLogs = 0
  if (config.AUDIT_LOG_RETENTION_DAYS !== undefined) {
    try {
      purgedAuditLogs = (await purgeOldAuditLogsService(config.AUDIT_LOG_RETENTION_DAYS)).deleted
    } catch (error) {
      logger.error({ err: error }, '保持期間を過ぎた監査ログの削除に失敗しました')
    }
  }

  // 利用計測は監査証跡より短い90日の表示期間に合わせて削除する
  let purgedUsageEvents = 0
  try {
    if (!config.isProduction || config.ENABLE_ADDITIONAL_RETENTION === 'true') purgedUsageEvents = (await purgeOldUsageEventsService()).deleted
  } catch (error) {
    logger.error({ err: error }, '保持期間を過ぎた利用計測の削除に失敗しました')
  }

  // 保持期間を過ぎた受信の記録の削除（#141。INTEGRATION_RUN_RETENTION_DAYS、既定400日）
  let purgedIntegrationRuns = 0
  try {
    purgedIntegrationRuns = (await purgeOldIntegrationRunsService(config.INTEGRATION_RUN_RETENTION_DAYS)).deleted
  } catch (error) {
    logger.error({ err: error }, '保持期間を過ぎた受信の記録の削除に失敗しました')
  }

  // 受信の記録とは別の表にある失敗アラートも同じ保持期間で消す。
  // 受信の記録が消せなくても試し、どちらかだけ残って容量が増え続けるのを避ける
  let purgedIntegrationAlerts = 0
  try {
    if (!config.isProduction || config.ENABLE_ADDITIONAL_RETENTION === 'true') purgedIntegrationAlerts = (await purgeOldIntegrationAlertsService(config.INTEGRATION_RUN_RETENTION_DAYS)).deleted
  } catch (error) {
    logger.error({ err: error }, '保持期間を過ぎた連携失敗アラートの削除に失敗しました')
  }

  const failed = results.filter((r) => r.error).length
  const succeeded = results.length - failed

  logger.info(
    {
      succeeded,
      failed,
      durationMs: Date.now() - startedAt,
      purgedCompetitorRateObservations,
      purgedCompetitorFetchRuns,
      purgedRefreshTokens,
      purgedTrials,
      purgedAuditLogs,
      purgedUsageEvents,
      purgedIntegrationRuns,
      aiComments: aiClient ? { failed: aiCommentFailures } : 'disabled',
      purgedIntegrationAlerts,
      failures: results.filter((r) => r.error).map((r) => ({ hotelId: r.hotelId, error: r.error })),
    },
    `日次バッチが完了しました（成功 ${succeeded} / 失敗 ${failed}）`
  )

  return { succeeded, failed }
}

runWithScheduledJobLock('daily', () => runDailyJob(), 6 * 60 * 60 * 1000)
  .then((outcome) => {
    const failed = outcome.status === 'completed' ? outcome.result.failed : 0
    process.exitCode = failed > 0 ? 1 : 0
  })
  .catch((error) => {
    logger.error({ err: error }, '日次バッチが異常終了しました')
    process.exitCode = 1
  })
  .finally(async () => {
    await disconnectDatabase()
  })
