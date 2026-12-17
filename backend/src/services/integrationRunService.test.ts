import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    integrationRun: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}))

import { prisma } from '../lib/prisma.js'
import { purgeOldIntegrationRunsService } from './integrationRunService.js'

const integrationRun = prisma.integrationRun as unknown as {
  findMany: ReturnType<typeof vi.fn>
  deleteMany: ReturnType<typeof vi.fn>
}

describe('purgeOldIntegrationRunsService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('保持期間を過ぎた行を1000件ずつ消す', async () => {
    const now = new Date('2026-12-08T00:00:00Z')
    const cutoff = new Date(now.getTime() - 400 * 86_400_000)
    const rows = Array.from({ length: 2001 }, (_, i) => ({
      id: `run-${i}`,
      createdAt: new Date(cutoff.getTime() - 1000),
    }))

    integrationRun.findMany.mockImplementation(async (args: { where: { createdAt: { lt: Date } }; take: number }) =>
      rows
        .filter((row) => row.createdAt < args.where.createdAt.lt)
        .slice(0, args.take)
        .map(({ id }) => ({ id }))
    )
    integrationRun.deleteMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => {
      expect(args.where.id.in.length).toBeLessThanOrEqual(1000)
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

    await expect(purgeOldIntegrationRunsService(400, now)).resolves.toEqual({ deleted: 2001 })
    expect(integrationRun.deleteMany).toHaveBeenCalledTimes(3)
    expect(rows).toHaveLength(0)
  })
})
