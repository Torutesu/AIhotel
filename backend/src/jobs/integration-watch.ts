import { logger } from '../utils/logger.js'
import { disconnectDatabase } from '../services/healthService.js'
import { checkStaleIntegrationsService } from '../services/integrationRunService.js'
import { purgeStaleReservationImportBatchesService } from '../services/reservationImportBatchService.js'
import { config } from '../lib/config.js'

// 受信の監視（#141・#144）。開発時は `pnpm --filter backend job:integration-watch`、
// 本番コンテナでは `job integration-watch`。スケジューラから1時間ごとに呼ぶ。
//
// 有効な連携キーがあるホテルについて、INTEGRATION_STALE_HOURS を超えてデータが届いていなければ
// ダッシュボードにアラートを立て、運用担当・サポートに通知する（INTEGRATION_ALERT_EMAILS・INTEGRATION_ALERT_WEBHOOK_URL）。
// 止まっている間は最初の1回だけ通知する。届いていればアラートを解決する。冪等なので何度動かしてもよい。

export async function runIntegrationWatchJob() {
  const startedAt = Date.now()
  const result = await checkStaleIntegrationsService()
  const purgedBatches = await purgeStaleReservationImportBatchesService()
  logger.info(
    { ...result, purgedBatches, staleHours: config.INTEGRATION_STALE_HOURS, durationMs: Date.now() - startedAt },
    `受信の監視が完了しました（対象 ${result.checked} / 届いていない ${result.stale} / 通知 ${result.notified} / 解決 ${result.resolved}）`
  )
  return result
}

runIntegrationWatchJob()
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
