import { createHmac } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { NextFunction, Request, Response } from 'express'
import { authenticate } from './operationsUsageAuth.js'
import { ApiError } from './errorHandler.js'
import { config } from '../lib/config.js'

function request(body: Record<string, unknown>, path = '/api/v1/operations-usage/report', time = String(Date.now()), signature?: string) {
  const serialized = JSON.stringify(body)
  const expected = createHmac('sha256', config.OPERATIONS_USAGE_KEY ?? '')
    .update(`${time}\nPOST\n${path}\n${serialized}`)
    .digest('hex')
  return {
    method: 'POST',
    originalUrl: path,
    body,
    get: (name: string) =>
      name === 'x-usage-time' ? time : name === 'x-usage-signature' ? (signature ?? expected) : undefined,
  } as Request
}

function run(req: Request) {
  const next = vi.fn() as NextFunction
  authenticate(req, {} as Response, next)
  return next
}

describe('operationsUsageAuth', () => {
  const body = { actorId: 'platform', role: 'PLATFORM_ADMIN' }

  it('accepts a fresh matching server-to-server HMAC signature', () => {
    const next = run(request(body))
    expect(next).toHaveBeenCalledWith()
  })

  it('rejects old timestamps and bad signatures', () => {
    const old = run(request(body, '/api/v1/operations-usage/report', String(Date.now() - 31_000)))
    expect(old).toHaveBeenCalledWith(expect.any(ApiError))
    const bad = run(request(body, '/api/v1/operations-usage/report', String(Date.now()), '0'.repeat(64)))
    expect(bad).toHaveBeenCalledWith(expect.any(ApiError))
  })
})
