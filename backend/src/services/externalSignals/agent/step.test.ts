import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../lib/prisma.js', () => ({
  prisma: {
    externalAgentRun: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}))

import { prisma } from '../../../lib/prisma.js'
import { EXTERNAL_AGENT_RUN_PURGE_BATCH_SIZE, purgeOldExternalAgentRunsService } from './step.js'

const externalAgentRun = prisma.externalAgentRun as unknown as {
  findMany: ReturnType<typeof vi.fn>
  deleteMany: ReturnType<typeof vi.fn>
}

describe('purgeOldExternalAgentRunsService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.setSystemTime(new Date('2026-12-08T00:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('保持期間を過ぎた実行記録を1000件ずつ消し、新しい記録は残す', async () => {
    const rows = [
      ...Array.from({ length: EXTERNAL_AGENT_RUN_PURGE_BATCH_SIZE * 2 + 1 }, (_, i) => ({
        id: `old-${i}`,
        startedAt: new Date('2025-08-01T00:00:00Z'),
      })),
      { id: 'recent', startedAt: new Date('2026-12-01T00:00:00Z') },
    ]

    externalAgentRun.findMany.mockImplementation(async (args: { where: { startedAt: { lt: Date } }; take: number }) =>
      rows
        .filter((row) => row.startedAt < args.where.startedAt.lt)
        .slice(0, args.take)
        .map(({ id }) => ({ id }))
    )
    externalAgentRun.deleteMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => {
      expect(args.where.id.in.length).toBeLessThanOrEqual(EXTERNAL_AGENT_RUN_PURGE_BATCH_SIZE)
      const ids = new Set(args.where.id.in)
      let count = 0
      for (let i = rows.length - 1; i >= 0; i--) {
        if (ids.has(rows[i].id)) {
          rows.splice(i, 1)
          count++
        }
      }
      return { count }
    })

    await expect(purgeOldExternalAgentRunsService()).resolves.toEqual({
      deleted: EXTERNAL_AGENT_RUN_PURGE_BATCH_SIZE * 2 + 1,
    })
    expect(externalAgentRun.deleteMany).toHaveBeenCalledTimes(3)
    expect(rows).toEqual([expect.objectContaining({ id: 'recent' })])
  })
})
