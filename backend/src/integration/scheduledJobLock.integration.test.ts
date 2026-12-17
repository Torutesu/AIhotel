import { describe, it, expect, afterAll } from 'vitest'
import { prisma } from '../lib/prisma.js'
import { runWithScheduledJobLock } from '../services/scheduledJobLockService.js'

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

describeIntegration('スケジュール実行ジョブの二重起動防止', () => {
  afterAll(async () => {
    await prisma.$disconnect()
  })

  it('同じ名前のジョブは実行中に二重起動しない', async () => {
    let releaseFirst!: () => void
    let markStarted!: () => void
    const started = new Promise<void>((resolve) => { markStarted = resolve })
    const release = new Promise<void>((resolve) => { releaseFirst = resolve })
    let secondRun = false

    const first = runWithScheduledJobLock('scheduled-job-lock-test', async () => {
      markStarted()
      // 本体が通常の PrismaClient を使っても、ロック保持側と接続を取り合わないことを確かめる
      await prisma.$queryRaw`SELECT 1`
      await release
      return 'first'
    }, 10_000)
    await started

    const second = await runWithScheduledJobLock('scheduled-job-lock-test', async () => {
      secondRun = true
      return 'second'
    }, 10_000)
    expect(second).toEqual({ status: 'skipped' })
    expect(secondRun).toBe(false)

    const other = await runWithScheduledJobLock('scheduled-job-lock-test-other', async () => 'other', 10_000)
    expect(other).toEqual({ status: 'completed', result: 'other' })

    releaseFirst()
    await expect(first).resolves.toEqual({ status: 'completed', result: 'first' })
  })

  it('前の実行が終われば同じ名前でも再び起動できる', async () => {
    await expect(runWithScheduledJobLock('scheduled-job-lock-test', async () => 'first', 10_000)).resolves.toEqual({ status: 'completed', result: 'first' })
    await expect(runWithScheduledJobLock('scheduled-job-lock-test', async () => 'second', 10_000)).resolves.toEqual({ status: 'completed', result: 'second' })
  })
})
