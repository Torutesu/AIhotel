import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    refreshToken: {
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
  },
}))

import { prisma } from '../lib/prisma.js'
import { purgeExpiredRefreshTokensService } from './authService.js'

const refreshToken = prisma.refreshToken as unknown as {
  findMany: ReturnType<typeof vi.fn>
  deleteMany: ReturnType<typeof vi.fn>
}

describe('purgeExpiredRefreshTokensService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.setSystemTime(new Date('2026-12-08T00:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('有効な行を残しながら、期限切れの行を1000件ずつ消す', async () => {
    const rows = [
      ...Array.from({ length: 2001 }, (_, i) => ({
        id: `expired-${i}`,
        expiresAt: new Date('2026-12-07T23:59:59Z'),
      })),
      { id: 'active', expiresAt: new Date('2026-12-09T00:00:00Z') },
    ]

    refreshToken.findMany.mockImplementation(async (args: { where: { expiresAt: { lt: Date } }; take: number }) =>
      rows
        .filter((row) => row.expiresAt < args.where.expiresAt.lt)
        .slice(0, args.take)
        .map(({ id }) => ({ id }))
    )
    refreshToken.deleteMany.mockImplementation(async (args: { where: { id: { in: string[] } } }) => {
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

    await expect(purgeExpiredRefreshTokensService()).resolves.toEqual({ deleted: 2001 })
    expect(refreshToken.deleteMany).toHaveBeenCalledTimes(3)
    expect(rows).toEqual([expect.objectContaining({ id: 'active' })])
  })
})
