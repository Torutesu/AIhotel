import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    auditLog: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}))

import { prisma } from '../lib/prisma.js'
import { purgeOldUsageEventsService } from './usageService.js'

const auditLog = prisma.auditLog as unknown as {
  findMany: ReturnType<typeof vi.fn>
  deleteMany: ReturnType<typeof vi.fn>
}

describe('purgeOldUsageEventsService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('計測開始点を残しながら、古い利用計測を1000件ずつ消す', async () => {
    const rows = [
      ...Array.from({ length: 2001 }, (_, i) => ({
        id: `usage-${i}`,
        action: 'USAGE',
        entity: 'Usage:open-dashboard',
        createdAt: new Date('2025-01-01T00:00:00Z'),
      })),
      { id: 'usage-start', action: 'USAGE', entity: 'UsageMeasurement', createdAt: new Date('2025-01-01T00:00:00Z') },
    ]

    auditLog.findMany.mockImplementation(async (args: {
      where: { action: string; entity: { startsWith: string }; createdAt: { lt: Date } }
      take: number
    }) =>
      rows
        .filter((row) => row.action === args.where.action && row.entity.startsWith(args.where.entity.startsWith) && row.createdAt < args.where.createdAt.lt)
        .slice(0, args.take)
        .map(({ id }) => ({ id }))
    )
    auditLog.deleteMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => {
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

    await expect(purgeOldUsageEventsService(new Date('2026-12-08T00:00:00Z'))).resolves.toEqual({ deleted: 2001 })
    expect(auditLog.deleteMany).toHaveBeenCalledTimes(3)
    expect(rows).toEqual([expect.objectContaining({ id: 'usage-start' })])
  })
})
