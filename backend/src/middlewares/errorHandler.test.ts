import { describe, expect, it, vi } from 'vitest'
import { Prisma } from '@prisma/client'
import type { Request, Response } from 'express'
import { errorHandler } from './errorHandler.js'

const prismaError = (code: string, meta?: Record<string, unknown>) =>
  new Prisma.PrismaClientKnownRequestError('x', { code, clientVersion: 'test', meta })

function statusOf(err: Error): number {
  const status = vi.fn().mockReturnThis()
  const res = { status, json: vi.fn().mockReturnThis(), headersSent: false, setHeader: vi.fn() } as unknown as Response
  errorHandler(err, { headers: {}, method: 'POST', path: '/' } as Request, res, vi.fn())
  return status.mock.calls[0][0]
}

describe('Prisma のエラーの HTTP ステータス', () => {
  // 取得 PC は 5xx だけを再送用にためる。400 で返すと、その晩のデータが失われる
  it('送り直せば通る DB エラーは 503', () => {
    for (const code of ['P1001', 'P1017', 'P2024', 'P2028', 'P2034']) expect(statusOf(prismaError(code)), code).toBe(503)
    for (const sqlState of ['57P01', '40P01', '40001', '08006', '53300']) expect(statusOf(prismaError('P2010', { code: sqlState })), sqlState).toBe(503)
  })

  it('起動してから一度も DB につながらないときも 503', () => {
    expect(statusOf(new Prisma.PrismaClientInitializationError("Can't reach database server", 'test'))).toBe(503)
  })

  it('値の誤りは 400、重複は 409、原因の分からない DB エラーは 500', () => {
    expect(statusOf(prismaError('P2000'))).toBe(400)
    expect(statusOf(prismaError('P2002'))).toBe(409)
    expect(statusOf(prismaError('P2010', { code: '42P01' }))).toBe(500)
    expect(statusOf(prismaError('P2021'))).toBe(500)
  })
})
