import { processCaptureRecomputations } from '../services/captureRecomputeService.js'
import { disconnectDatabase } from '../services/healthService.js'
import { logger } from '../utils/logger.js'

processCaptureRecomputations().then((results) => {
  logger.info({ results }, '受信完了した施設の再計算')
  process.exitCode = results.some((r) => !r.ok) ? 1 : 0
}).catch(() => {
  logger.error('受信後の再計算ジョブに失敗しました')
  process.exitCode = 1
}).finally(disconnectDatabase)
