import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    $transaction: vi.fn(),
    tenant: {
      findMany: vi.fn(),
    },
  },
}))
vi.mock('./reportsService.js', () => ({ deleteHotelReportCache: vi.fn().mockResolvedValue(0) }))

import { prisma } from '../lib/prisma.js'
import { purgeExpiredTrialsService } from './trialsService.js'

const db = prisma as unknown as {
  $transaction: ReturnType<typeof vi.fn>
  tenant: { findMany: ReturnType<typeof vi.fn> }
}

describe('purgeExpiredTrialsService', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.setSystemTime(new Date('2026-12-08T00:00:00Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('1件の削除に失敗しても残りを消し、失敗はジョブへ返す', async () => {
    db.tenant.findMany.mockResolvedValue([{ id: 'bad' }, { id: 'good' }])
    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([
        { trialKind: 'DEALER', trialExpiresAt: new Date('2026-10-01T00:00:00Z') },
      ]),
      user: {
        deleteMany: vi.fn().mockImplementation(async ({ where }: { where: { tenantId: string } }) => {
          if (where.tenantId === 'bad') throw new Error('delete failed')
          return { count: 1 }
        }),
      },
      hotel: { findMany: vi.fn().mockResolvedValue([{ id: 'hotel' }]) },
      refreshToken: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      auditLog: { deleteMany: vi.fn().mockResolvedValue({ count: 0 }) },
      tenant: { delete: vi.fn().mockResolvedValue({ id: 'good' }) },
    }
    db.$transaction.mockImplementation(async (callback: (txArg: typeof tx) => Promise<unknown>) => callback(tx))

    await expect(purgeExpiredTrialsService()).rejects.toThrow('期限切れトライアルの削除に1件失敗しました')
    expect(tx.tenant.delete).toHaveBeenCalledTimes(1)
    expect(tx.tenant.delete).toHaveBeenCalledWith({ where: { id: 'good' } })
  })
})
