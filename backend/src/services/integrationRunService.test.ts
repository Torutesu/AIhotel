import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    integrationRun: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    alert: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    integrationKey: {
      findMany: vi.fn(),
    },
    $transaction: vi.fn(),
  },
}))

import { prisma } from '../lib/prisma.js'
import { checkStaleIntegrationsService, purgeOldIntegrationAlertsService, purgeOldIntegrationRunsService } from './integrationRunService.js'

const integrationRun = prisma.integrationRun as unknown as {
  findMany: ReturnType<typeof vi.fn>
  deleteMany: ReturnType<typeof vi.fn>
}

const alert = prisma.alert as unknown as {
  findMany: ReturnType<typeof vi.fn>
  deleteMany: ReturnType<typeof vi.fn>
}

const integrationKey = prisma.integrationKey as unknown as {
  findMany: ReturnType<typeof vi.fn>
}
const transaction = prisma.$transaction as unknown as ReturnType<typeof vi.fn>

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

describe('purgeOldIntegrationAlertsService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('保持期間を過ぎた失敗・競合変動アラートを1000件ずつ消す', async () => {
    const now = new Date('2026-12-08T00:00:00Z')
    const cutoff = new Date(now.getTime() - 400 * 86_400_000)
    const rows = Array.from({ length: 2001 }, (_, i) => ({
      id: `alert-${i}`,
      ruleKey: `INTEGRATION_FAILED:otb:2025-11-${String((i % 28) + 1).padStart(2, '0')}`,
      detectedAt: new Date(cutoff.getTime() - 1000),
    }))
    rows.push({ id: 'competitor-move', ruleKey: 'COMPETITOR_PRICE_MOVE:c1:2025-11-01T00:00:00.000Z', detectedAt: new Date(cutoff.getTime() - 1000) })
    rows.push({ id: 'stale', ruleKey: 'INTEGRATION_STALE', detectedAt: new Date(cutoff.getTime() - 1000) })
    rows.push({ id: 'recent', ruleKey: 'INTEGRATION_FAILED:otb:2026-12-08', detectedAt: now })

    type AlertWhere = {
      detectedAt: { lt: Date }
      ruleKey?: { startsWith: string }
      OR?: Array<{ ruleKey: { startsWith: string } }>
    }
    const matches = (row: { ruleKey: string; detectedAt: Date }, where: AlertWhere) => {
      const prefixes = where.OR ? where.OR.map((w) => w.ruleKey.startsWith) : [where.ruleKey?.startsWith ?? '']
      return prefixes.some((prefix) => row.ruleKey.startsWith(prefix)) && row.detectedAt < where.detectedAt.lt
    }
    alert.findMany.mockImplementation(async (args: { where: AlertWhere; take: number }) =>
      rows
        .filter((row) => matches(row, args.where))
        .slice(0, args.take)
        .map(({ id }) => ({ id }))
    )
    alert.deleteMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => {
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

    await expect(purgeOldIntegrationAlertsService(400, now)).resolves.toEqual({ deleted: 2002 })
    expect(alert.deleteMany).toHaveBeenCalledTimes(3)
    expect(rows.map((row) => row.id)).toEqual(['stale', 'recent'])
  })
})

describe('checkStaleIntegrationsService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('ホテル単位の監視が失敗した件数を返す', async () => {
    integrationKey.findMany.mockResolvedValue([
      { hotelId: 'hotel-1', tenantId: 'tenant-1', createdAt: new Date('2026-12-01T00:00:00Z'), tenant: { trialExpiresAt: null } },
    ])
    transaction.mockRejectedValue(new Error('database unavailable'))

    await expect(checkStaleIntegrationsService({ now: new Date('2026-12-08T00:00:00Z') })).resolves.toMatchObject({ checked: 1, failed: 1 })
  })
})
