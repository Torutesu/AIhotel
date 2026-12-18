import { afterEach, describe, expect, it, vi } from 'vitest'
import { prisma } from '../lib/prisma.js'
import { recordPlatformTenantAccess, resetPlatformAccessMemory } from './auditService.js'

afterEach(() => {
  vi.restoreAllMocks()
  resetPlatformAccessMemory()
})

describe('recordPlatformTenantAccess', () => {
  it('監査ログの書き込みに失敗したときは、次の閲覧で記録をやり直す', async () => {
    let calls = 0
    vi.spyOn(prisma.auditLog, 'create').mockImplementation((() => {
      calls += 1
      return calls === 1 ? Promise.reject(new Error('write failed')) : Promise.resolve({})
    }) as never)

    const input = {
      userId: 'platform-user',
      tenantId: 'tenant-1',
      method: 'GET',
      path: '/api/v1/platform/audit-logs',
      scope: 'audit-logs',
    }
    await recordPlatformTenantAccess(input, 1_000)
    await recordPlatformTenantAccess(input, 2_000)

    expect(calls).toBe(2)
  })
})
