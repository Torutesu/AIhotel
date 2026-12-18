import { PrismaClient } from '@prisma/client'
import { logger } from '../utils/logger.js'

export type ScheduledJobOutcome<T> = { status: 'completed'; result: T } | { status: 'skipped' }

/**
 * スケジューラから起動するジョブの二重実行を防ぐ。
 * 実行中プロセスが止まればトランザクション終了と一緒にロックも外れる。
 * timeoutMs を過ぎた場合は途中でロックが外れることがあるため、想定より十分長く取る。
 */
export async function runWithScheduledJobLock<T>(
  jobName: string,
  run: () => Promise<T>,
  timeoutMs: number
): Promise<ScheduledJobOutcome<T>> {
  // ロック用の接続を分ける。ジョブ本体が通常の PrismaClient を使っていても、
  // connection_limit=1 の設定でロック保持側の接続待ちに入らないようにするため
  const lockPrisma = new PrismaClient()
  try {
    const outcome = await lockPrisma.$transaction(
      async (tx) => {
        const rows = await tx.$queryRaw<Array<{ acquired: boolean }>>`
          SELECT pg_try_advisory_xact_lock(hashtext('scheduled-job'), hashtext(${jobName})) AS acquired
        `
        if (!rows[0]?.acquired) return { status: 'skipped' as const }
        return { status: 'completed' as const, result: await run() }
      },
      { timeout: timeoutMs }
    )
    if (outcome.status === 'skipped') logger.info({ jobName }, '同じスケジュール実行ジョブが動いているため重複起動を終了します')
    return outcome
  } finally {
    await lockPrisma.$disconnect()
  }
}
