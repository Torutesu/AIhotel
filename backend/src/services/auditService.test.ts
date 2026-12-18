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
import { purgeOldAuditLogsService } from './auditService.js'

const auditLog = prisma.auditLog as unknown as {
  findMany: ReturnType<typeof vi.fn>
  deleteMany: ReturnType<typeof vi.fn>
}

describe('purgeOldAuditLogsService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('利用計測を残しながら、保持期間を過ぎた監査ログを1000件ずつ消す', async () => {
    const now = new Date('2026-12-08T00:00:00Z')
    const threshold = new Date(now.getTime() - 365 * 86_400_000)
    const rows = [
      ...Array.from({ length: 2001 }, (_, i) => ({
        id: `audit-${i}`,
        action: 'UPDATE',
        createdAt: new Date(threshold.getTime() - 1000),
      })),
      { id: 'usage-old', action: 'USAGE', createdAt: new Date(threshold.getTime() - 1000) },
    ]

    auditLog.findMany.mockImplementation(async (args: { where: { createdAt: { lt: Date }; action: { not: string } }; take: number }) =>
      rows
        .filter((row) => row.createdAt < args.where.createdAt.lt && row.action !== args.where.action.not)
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

    await expect(purgeOldAuditLogsService(365, now)).resolves.toEqual({ deleted: 2001 })
    expect(auditLog.deleteMany).toHaveBeenCalledTimes(3)
    expect(rows).toEqual([expect.objectContaining({ id: 'usage-old' })])
  })
})
