import { logger } from '../utils/logger.js'
import { disconnectDatabase } from '../services/healthService.js'
import { checkStaleIntegrationsService } from '../services/integrationRunService.js'
import { purgeStaleReservationImportBatchesService } from '../services/reservationImportBatchService.js'
import { countStaleReservationCaptures } from '../services/reservationCaptureService.js'
import { config } from '../lib/config.js'
import { checkSiteControllerWatchService } from '../services/siteControllerWatchService.js'
import { runWithScheduledJobLock } from '../services/scheduledJobLockService.js'

// 受信の監視（#141・#144）。開発時は `pnpm --filter backend job:integration-watch`、
// 本番コンテナでは `job integration-watch`。スケジューラから1時間ごとに呼ぶ。
//
// 有効な連携キーがあるホテルについて、INTEGRATION_STALE_HOURS を超えてデータが届いていなければ
// ダッシュボードにアラートを立て、運用担当・サポートに通知する（INTEGRATION_ALERT_EMAILS・INTEGRATION_ALERT_WEBHOOK_URL）。
// 止まっている間は最初の1回だけ通知する。届いていればアラートを解決する。
// TAP/PMSの導入前にTLだけ監視する場合は --site-controller-only を使う。

export async function runIntegrationWatchJob(siteControllerOnly = false) {
  const startedAt = Date.now()
  const pms = siteControllerOnly ? null : await checkStaleIntegrationsService()
  const siteController = await checkSiteControllerWatchService()
  const purgeEnabled = !siteControllerOnly && (!config.isProduction || config.ENABLE_ADDITIONAL_RETENTION === 'true')
  const purgedBatches = purgeEnabled ? await purgeStaleReservationImportBatchesService() : 0
  const staleCaptureCandidates = siteControllerOnly ? 0 : await countStaleReservationCaptures()
  logger.info(
    { purgedBatches, staleCaptureCandidates, pms, siteController, staleHours: config.INTEGRATION_STALE_HOURS, durationMs: Date.now() - startedAt },
    '受信の監視が完了しました',
  )
  if ((pms?.failed ?? 0) > 0 || siteController.failed > 0) throw new Error('連携の受信監視が一部失敗しました')
  return { pms, siteController }
}

runWithScheduledJobLock('integration-watch', () => runIntegrationWatchJob(process.argv.includes('--site-controller-only')), 55 * 60 * 1000)
  .then(() => {
    process.exitCode = 0
  })
  .catch((error) => {
    logger.error({ err: error }, '受信の監視が異常終了しました')
    process.exitCode = 1
  })
  .finally(async () => {
    await disconnectDatabase()
  })
