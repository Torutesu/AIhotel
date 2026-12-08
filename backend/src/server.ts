import { app } from './app.js'
import { config } from './lib/config.js'
import { logger } from './utils/logger.js'
import { disconnectDatabase } from './services/healthService.js'
import { loadStoredHolidays } from './services/externalSignals/holidays.js'
import { createGracefulShutdown } from './lib/shutdown.js'

// HTTP サーバーの起動とグレースフルシャットダウンのみを担当する（C-10）。
// Express アプリの組み立ては app.ts にあり、統合テストは listen せずに
// app を import できる。

const PORT = config.PORT

// 外部要因ジョブが保存した新しい年の祝日を読む（D-13）。待たずに起動する（読めなくても同梱の一覧で動く）
void loadStoredHolidays()

export const server = app.listen(PORT, () => {
  logger.info({
    port: PORT,
    env: config.NODE_ENV,
    frontend: config.FRONTEND_URL,
  }, `🚀 Backend server running on http://localhost:${PORT}`)
})

// Graceful shutdown（#139）。処理中のリクエストを待ち、停止中は /readyz を 503 にする（lib/shutdown.ts）
const gracefulShutdown = createGracefulShutdown({
  server,
  timeoutMs: config.SHUTDOWN_TIMEOUT_MS,
  delayMs: config.SHUTDOWN_DELAY_MS,
  onClosed: async () => {
    await disconnectDatabase()
    logger.info('Database connection closed')
  },
  exit: (code) => process.exit(code),
  log: {
    info: (msg) => logger.info(msg),
    warn: (obj, msg) => logger.warn(obj, msg),
    error: (msg) => logger.error(msg),
  },
})

process.on('SIGTERM', () => gracefulShutdown('SIGTERM'))
process.on('SIGINT', () => gracefulShutdown('SIGINT'))

// Handle uncaught errors
process.on('uncaughtException', (error) => {
  logger.fatal({ err: error }, 'Uncaught Exception')
  process.exit(1)
})

process.on('unhandledRejection', (reason, promise) => {
  logger.error({ reason, promise }, 'Unhandled Rejection')
})
