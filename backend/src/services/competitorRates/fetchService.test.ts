import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/prisma.js', () => ({
  prisma: {
    competitorFetchRun: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    competitorRateObservation: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}))

import { prisma } from '../../lib/prisma.js'
import {
  COMPETITOR_FETCH_RUN_PURGE_BATCH_SIZE,
  COMPETITOR_RATE_OBSERVATION_PURGE_BATCH_SIZE,
  purgeOldCompetitorFetchRunsService,
  purgeOldCompetitorRateObservationsService,
} from './fetchService.js'

const competitorFetchRun = prisma.competitorFetchRun as unknown as {
  findMany: ReturnType<typeof vi.fn>
  deleteMany: ReturnType<typeof vi.fn>
}
const competitorRateObservation = prisma.competitorRateObservation as unknown as {
  findMany: ReturnType<typeof vi.fn>
  deleteMany: ReturnType<typeof vi.fn>
}

describe('purgeOldCompetitorFetchRunsService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.setSystemTime(new Date('2026-12-08T00:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('実行記録だけを保持期間で消し、最初の実行でも分割する', async () => {
    const rows = [
      ...Array.from({ length: COMPETITOR_FETCH_RUN_PURGE_BATCH_SIZE * 2 + 1 }, (_, i) => ({
        id: `old-${i}`,
        startedAt: new Date('2025-08-01T00:00:00Z'),
      })),
      { id: 'recent', startedAt: new Date('2026-12-01T00:00:00Z') },
    ]

    competitorFetchRun.findMany.mockImplementation(async (args: { where: { startedAt: { lt: Date } }; take: number }) =>
      rows
        .filter((row) => row.startedAt < args.where.startedAt.lt)
        .slice(0, args.take)
        .map(({ id }) => ({ id }))
    )
    competitorFetchRun.deleteMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => {
      expect(args.where.id.in.length).toBeLessThanOrEqual(COMPETITOR_FETCH_RUN_PURGE_BATCH_SIZE)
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

    await expect(purgeOldCompetitorFetchRunsService()).resolves.toEqual({
      deleted: COMPETITOR_FETCH_RUN_PURGE_BATCH_SIZE * 2 + 1,
    })
    expect(competitorFetchRun.deleteMany).toHaveBeenCalledTimes(3)
    expect(rows).toEqual([expect.objectContaining({ id: 'recent' })])
  })
})


describe('purgeOldCompetitorRateObservationsService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.setSystemTime(new Date('2026-12-08T00:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('30日前より古い観測値だけを1000件ずつ消す', async () => {
    const rows = [
      ...Array.from({ length: COMPETITOR_RATE_OBSERVATION_PURGE_BATCH_SIZE * 2 + 1 }, (_, i) => ({
        id: `old-${i}`,
        observedAt: new Date('2026-10-01T00:00:00Z'),
      })),
      { id: 'recent', observedAt: new Date('2026-12-01T00:00:00Z') },
    ]

    competitorRateObservation.findMany.mockImplementation(async (args: { where: { observedAt: { lt: Date } }; take: number }) =>
      rows
        .filter((row) => row.observedAt < args.where.observedAt.lt)
        .slice(0, args.take)
        .map(({ id }) => ({ id }))
    )
    competitorRateObservation.deleteMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => {
      expect(args.where.id.in.length).toBeLessThanOrEqual(COMPETITOR_RATE_OBSERVATION_PURGE_BATCH_SIZE)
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

    await expect(purgeOldCompetitorRateObservationsService()).resolves.toEqual({
      deleted: COMPETITOR_RATE_OBSERVATION_PURGE_BATCH_SIZE * 2 + 1,
    })
    expect(competitorRateObservation.deleteMany).toHaveBeenCalledTimes(3)
    expect(rows).toEqual([expect.objectContaining({ id: 'recent' })])
  })
})
