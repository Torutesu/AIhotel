import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { encryptSecret, generateTotpSecret } from '../lib/totp.js'

// ログインの IP 単位のレート制限と多要素認証の1段目。
// ほかのテストは上限を 1000 に緩めているので、ここだけ小さい上限でアプリを読む（config は読み込み時に固まる）

const KEY = Buffer.alloc(32, 7).toString('base64')
process.env.MFA_ENCRYPTION_KEY = KEY
process.env.LOGIN_RATE_LIMIT_MAX = '3'

const describeIntegration = process.env.DATABASE_URL ? describe : describe.skip
const PREFIX = 'loginlimittest'
const PASSWORD = 'Test123456'
const MFA_USER = `${PREFIX}-mfa@example.com`
const PLAIN_USER = `${PREFIX}-plain@example.com`

describeIntegration('ログインのレート制限と多要素認証', () => {
  let app: Express
  let prisma: PrismaClient

  async function cleanup() {
    await prisma.auditLog.deleteMany({ where: { tenantId: PREFIX } })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: PREFIX } })
  }

  const login = (email: string, body: Record<string, string> = {}) =>
    request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD, ...body })

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()
    await prisma.tenant.create({ data: { id: PREFIX, code: PREFIX, name: 'レート制限テスト' } })
    const common = { tenantId: PREFIX, role: 'ADMIN' as const, password: await bcrypt.hash(PASSWORD, 10), passwordChangedAt: new Date() }
    await prisma.user.create({ data: { ...common, email: PLAIN_USER, name: 'MFAなし' } })
    await prisma.user.create({
      data: { ...common, email: MFA_USER, name: 'MFAあり', mfaEnabled: true, mfaSecret: encryptSecret(generateTotpSecret(), KEY) },
    })
  })

  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })

  it('正しいパスワードでコードを求められただけでは回数に数えず、コードの誤りは数える', async () => {
    for (let i = 0; i < 5; i += 1) {
      const res = await login(MFA_USER)
      expect(res.status).toBe(401)
      expect(res.body.errors?.[0]?.field).toBe('mfaCode')
    }
    expect((await login(PLAIN_USER)).status).toBe(200)

    for (let i = 0; i < 3; i += 1) expect((await login(MFA_USER, { mfaCode: '000000' })).status).toBe(401)
    expect((await login(PLAIN_USER)).status).toBe(429)
  })
})
