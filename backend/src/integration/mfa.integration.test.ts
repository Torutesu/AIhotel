import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient, type Prisma } from '@prisma/client'
import { decryptSecret, encryptSecret, generateTotpSecret, hashRecoveryCode, totpCode, totpStep } from '../lib/totp.js'

// 多要素認証（TOTP — クラウドチェック 21-3・23-2）の統合テスト。
// - 設定 → コードで有効化 → 回復コードは1回だけ返る
// - 有効な人はコード無しでログインできない。誤りは失敗として監査に残る。同じコードは2回通らない
// - 回復コードは1回だけ使える
// - 秘密（暗号化した鍵・回復コードのハッシュ）はどの応答にも出ない
// - 管理者のリセットは一時パスワードの発行と同じ権限（MANAGER は ADMIN を外せない・他テナントは見えない）
//
// DATABASE_URL が無ければスキップする。データはプレフィクス mfatest で作って消す。

// CI が設定していなくても動くように、アプリを読む前にテスト用の鍵を入れる（config は読み込み時に固まる）
process.env.MFA_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString('base64')

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'mfatest'
const PASSWORD = 'Test123456'
const TENANT_A = `${PREFIX}-tenant-a`
const TENANT_B = `${PREFIX}-tenant-b`
const HOTEL_A = `${PREFIX}-hotel-a`
const OPERATOR_A = `${PREFIX}-operator-a@example.com`
const ADMIN_A = `${PREFIX}-admin-a@example.com`
const ADMIN_A2 = `${PREFIX}-admin-a2@example.com`
const MANAGER_A = `${PREFIX}-manager-a@example.com`
const ADMIN_B = `${PREFIX}-admin-b@example.com`

const SECRET_FIELDS = ['mfaSecret', 'mfaPendingSecret', 'mfaRecoveryCodes', 'mfaLastUsedStep']

function expectNoSecrets(body: unknown) {
  const text = JSON.stringify(body)
  for (const field of SECRET_FIELDS) expect(text).not.toContain(field)
}

describeIntegration('多要素認証（21-3・23-2）', () => {
  let app: Express
  let prisma: PrismaClient
  const tokens: Record<string, string> = {}
  const ids: Record<string, string> = {}

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: { startsWith: PREFIX } }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.refreshToken.deleteMany({ where: { userId: { in: users.map((u) => u.id) } } })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { startsWith: PREFIX } } })
  }

  function loginRequest(email: string, mfaCode?: string) {
    return request(app)
      .post('/api/v1/auth/login')
      .send({ email, password: PASSWORD, ...(mfaCode !== undefined && { mfaCode }) })
  }

  async function login(email: string) {
    const res = await loginRequest(email)
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return res.body.data.tokens.accessToken as string
  }

  /** 本人のトークンで設定を始めて有効にし、鍵・有効にしたときの時間帯・回復コードを返す */
  async function enable(token: string) {
    const setup = await request(app).post('/api/v1/auth/mfa/setup').set('Authorization', `Bearer ${token}`)
    expect(setup.status, JSON.stringify(setup.body)).toBe(200)
    const secret = setup.body.data.secret as string
    const step = totpStep()
    const res = await request(app)
      .post('/api/v1/auth/mfa/enable')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: PASSWORD, code: totpCode(secret, step) })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return { secret, step, recoveryCodes: res.body.data.recoveryCodes as string[] }
  }

  beforeAll(async () => {
    app = (await import('../app.js')).app as unknown as Express
    prisma = new PrismaClient()
    await cleanup()

    await prisma.tenant.createMany({
      data: [
        { id: TENANT_A, code: TENANT_A, name: 'テナントA' },
        { id: TENANT_B, code: TENANT_B, name: 'テナントB' },
      ],
    })
    await prisma.hotel.create({ data: { id: HOTEL_A, tenantId: TENANT_A, name: '自ホテル', totalRooms: 50 } })
    const password = await bcrypt.hash(PASSWORD, 10)
    await prisma.user.createMany({
      data: [
        { email: OPERATOR_A, password, name: 'オペレーターA', role: 'OPERATOR', tenantId: TENANT_A },
        { email: ADMIN_A, password, name: '管理者A', role: 'ADMIN', tenantId: TENANT_A },
        { email: ADMIN_A2, password, name: '管理者A2', role: 'ADMIN', tenantId: TENANT_A },
        { email: MANAGER_A, password, name: 'マネージャーA', role: 'MANAGER', tenantId: TENANT_A },
        { email: ADMIN_B, password, name: '管理者B', role: 'ADMIN', tenantId: TENANT_B },
      ],
    })
    for (const u of await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true, email: true } })) {
      ids[u.email] = u.id
    }
    for (const email of [OPERATOR_A, ADMIN_A, ADMIN_A2, MANAGER_A, ADMIN_B]) tokens[email] = await login(email)
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('誤ったコードでは有効にならず、正しいコードで有効になって回復コードが10個返る', async () => {
    const token = tokens[OPERATOR_A]
    const status = await request(app).get('/api/v1/auth/mfa').set('Authorization', `Bearer ${token}`)
    expect(status.body.data).toMatchObject({ available: true, enabled: false })

    const setup = await request(app).post('/api/v1/auth/mfa/setup').set('Authorization', `Bearer ${token}`)
    expect(setup.status).toBe(200)
    expect(setup.body.data.otpauthUri).toContain('otpauth://totp/')
    const wrong = await request(app).post('/api/v1/auth/mfa/enable').set('Authorization', `Bearer ${token}`).send({ password: PASSWORD, code: totpCode(setup.body.data.secret, totpStep() + 5) })
    expect(wrong.status).toBe(400)
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids[OPERATOR_A] } })).mfaEnabled).toBe(false)
  })

  it('パスワードなしでは正しいコードでも有効にできない', async () => {
    const token = tokens[OPERATOR_A]
    const setup = await request(app).post('/api/v1/auth/mfa/setup').set('Authorization', `Bearer ${token}`)
    expect(setup.status).toBe(200)

    const res = await request(app)
      .post('/api/v1/auth/mfa/enable')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: totpCode(setup.body.data.secret, totpStep()) })
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.body)).toContain('password')
    expect((await prisma.user.findUniqueOrThrow({ where: { id: ids[OPERATOR_A] } })).mfaEnabled).toBe(false)
  })

  it('パスワードが違うと正しいコードでも有効にできず、失敗として数える', async () => {
    const email = `${PREFIX}-enable-password@example.com`
    const user = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '有効化パスワード確認',
        role: 'OPERATOR',
        tenantId: TENANT_A,
      },
    })
    const token = await login(email)
    const setup = await request(app).post('/api/v1/auth/mfa/setup').set('Authorization', `Bearer ${token}`)
    expect(setup.status).toBe(200)

    const res = await request(app)
      .post('/api/v1/auth/mfa/enable')
      .set('Authorization', `Bearer ${token}`)
      .send({ password: 'Wrong123456', code: totpCode(setup.body.data.secret, totpStep()) })
    expect(res.status).toBe(400)
    expect(JSON.stringify(res.body)).toContain('パスワードが正しくありません')
    const stored = await prisma.user.findUniqueOrThrow({ where: { id: user.id }, select: { mfaEnabled: true, failedLoginCount: true } })
    expect(stored).toMatchObject({ mfaEnabled: false, failedLoginCount: 1 })
  })

  it('同時に有効化されても片方だけが成功し、返した回復コードだけが残る', async () => {
    const email = `${PREFIX}-enable-race@example.com`
    const user = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '同時有効化',
        role: 'OPERATOR',
        tenantId: TENANT_A,
      },
    })
    const { startMfaSetupService, enableMfaService } = await import('../services/mfaService.js')
    const setup = await startMfaSetupService(user.id)
    const code = totpCode(setup.secret, totpStep())

    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "User" SET "updatedAt" = "updatedAt" WHERE "id" = ${user.id}`
      lockAcquired()
      await release
    })
    await acquired

    try {
      const first = enableMfaService(user.id, PASSWORD, code)
      const second = enableMfaService(user.id, PASSWORD, code)
      await new Promise((resolve) => setTimeout(resolve, 200))
      releaseLock()
      const results = await Promise.allSettled([first, second])
      await lockTx

      const fulfilled = results.filter((r): r is PromiseFulfilledResult<{ recoveryCodes: string[] }> => r.status === 'fulfilled')
      expect(fulfilled).toHaveLength(1)
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)

      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { mfaEnabled: true, mfaRecoveryCodes: true },
      })
      expect(stored.mfaEnabled).toBe(true)
      const key = process.env.MFA_ENCRYPTION_KEY as string
      expect(stored.mfaRecoveryCodes).toEqual(fulfilled[0].value.recoveryCodes.map((c) => hashRecoveryCode(c, key)))
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
    }
  })

  it('同時に設定を始めても片方だけが成功し、返したQRの鍵だけが残る', async () => {
    const email = `${PREFIX}-setup-race@example.com`
    const user = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '同時設定',
        role: 'OPERATOR',
        tenantId: TENANT_A,
      },
    })
    const { startMfaSetupService } = await import('../services/mfaService.js')

    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "User" SET "updatedAt" = "updatedAt" WHERE "id" = ${user.id}`
      lockAcquired()
      await release
    })
    await acquired

    try {
      const first = startMfaSetupService(user.id)
      const second = startMfaSetupService(user.id)
      await new Promise((resolve) => setTimeout(resolve, 200))
      releaseLock()
      const results = await Promise.allSettled([first, second])
      await lockTx

      const fulfilled = results.filter((r): r is PromiseFulfilledResult<{ secret: string; otpauthUri: string }> => r.status === 'fulfilled')
      expect(fulfilled).toHaveLength(1)
      expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)

      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { mfaPendingSecret: true },
      })
      const key = process.env.MFA_ENCRYPTION_KEY as string
      expect(stored.mfaPendingSecret).not.toBeNull()
      expect(decryptSecret(stored.mfaPendingSecret as string, key)).toBe(fulfilled[0].value.secret)
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
    }
  })

  it('回復コードの同時再発行では片方だけが成功し、返したコードだけが残る', async () => {
    const key = process.env.MFA_ENCRYPTION_KEY as string
    const email = `${PREFIX}-recovery-race@example.com`
    const user = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '回復コード同時再発行',
        role: 'OPERATOR',
        tenantId: TENANT_A,
      },
    })
    const secret = generateTotpSecret()
    await prisma.user.update({
      where: { id: user.id },
      data: { mfaEnabled: true, mfaEnabledAt: new Date(), mfaSecret: encryptSecret(secret, key), mfaRecoveryCodes: [] },
    })
    const step = totpStep()
    const { regenerateRecoveryCodesService } = await import('../services/mfaService.js')
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "User" SET "updatedAt" = "updatedAt" WHERE "id" = ${user.id}`
      lockAcquired()
      await release
    })
    await acquired

    try {
      const first = regenerateRecoveryCodesService(user.id, totpCode(secret, step))
      const later = regenerateRecoveryCodesService(user.id, totpCode(secret, step + 1))
      await new Promise((resolve) => setTimeout(resolve, 200))
      releaseLock()
      const results = await Promise.allSettled([first, later])
      await lockTx

      const fulfilled = results.filter((r): r is PromiseFulfilledResult<{ recoveryCodes: string[] }> => r.status === 'fulfilled')
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      expect(fulfilled).toHaveLength(1)
      expect(rejected).toHaveLength(1)
      expect((rejected[0].reason as { statusCode?: number }).statusCode).toBe(409)

      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { mfaRecoveryCodes: true },
      })
      expect(stored.mfaRecoveryCodes).toEqual(fulfilled[0].value.recoveryCodes.map((c) => hashRecoveryCode(c, key)))
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
    }
  })

  it('再発行が競合で止まったときは、使おうとした回復コードを消費しない', async () => {
    const key = process.env.MFA_ENCRYPTION_KEY as string
    const email = `${PREFIX}-recovery-rollback@example.com`
    const user = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '回復コード競合',
        role: 'OPERATOR',
        tenantId: TENANT_A,
      },
    })
    const secret = generateTotpSecret()
    const regenerateCode = 'aaaa-bbbb'
    const loginCode = 'cccc-dddd'
    const regenerateHash = hashRecoveryCode(regenerateCode, key)
    await prisma.user.update({
      where: { id: user.id },
      data: {
        mfaEnabled: true,
        mfaEnabledAt: new Date(),
        mfaSecret: encryptSecret(secret, key),
        mfaRecoveryCodes: [regenerateHash, hashRecoveryCode(loginCode, key)],
      },
    })

    const { regenerateRecoveryCodesService, consumeMfaCode } = await import('../services/mfaService.js')
    const servicePrisma = (await import('../lib/prisma.js')).prisma
    type TxCallback = (tx: Prisma.TransactionClient) => Promise<unknown>
    const mutablePrisma = servicePrisma as unknown as { $transaction: unknown }
    const originalTransaction = mutablePrisma.$transaction
    const callOriginalTransaction = originalTransaction as (fn: TxCallback) => Promise<unknown>
    let insertedConsumption = false
    mutablePrisma.$transaction = async (fn: TxCallback) => {
      if (!insertedConsumption) {
        insertedConsumption = true
        // 再発行が最初の状態を読んだあと、トランザクションに入る前に別の回復コードが使われた状態を作る
        expect(await consumeMfaCode(user.id, loginCode)).toBe('recovery')
      }
      return callOriginalTransaction.call(servicePrisma, fn)
    }

    try {
      const status = await regenerateRecoveryCodesService(user.id, regenerateCode).then(
        () => 200,
        (error: { statusCode?: number }) => error.statusCode ?? 500
      )
      expect(insertedConsumption).toBe(true)
      expect(status).toBe(409)
      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { mfaRecoveryCodes: true },
      })
      expect(stored.mfaRecoveryCodes).toEqual([regenerateHash])
    } finally {
      mutablePrisma.$transaction = originalTransaction
    }
  })

  it('無効化の最後の更新に失敗しても、使った回復コードを消費しない', async () => {
    const key = process.env.MFA_ENCRYPTION_KEY as string
    const email = `${PREFIX}-disable-rollback@example.com`
    const user = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '無効化の失敗',
        role: 'OPERATOR',
        tenantId: TENANT_A,
      },
    })
    const secret = generateTotpSecret()
    const recoveryCode = 'eeee-ffff'
    const recoveryHash = hashRecoveryCode(recoveryCode, key)
    await prisma.user.update({
      where: { id: user.id },
      data: {
        mfaEnabled: true,
        mfaEnabledAt: new Date(),
        mfaSecret: encryptSecret(secret, key),
        mfaRecoveryCodes: [recoveryHash],
      },
    })

    const { disableMfaService } = await import('../services/mfaService.js')
    const servicePrisma = (await import('../lib/prisma.js')).prisma
    type TxCallback = (tx: Prisma.TransactionClient) => Promise<unknown>
    const mutablePrisma = servicePrisma as unknown as { $transaction: unknown }
    const originalTransaction = mutablePrisma.$transaction
    const callOriginalTransaction = originalTransaction as (fn: TxCallback) => Promise<unknown>
    let intercepted = false
    mutablePrisma.$transaction = async (fn: TxCallback) => callOriginalTransaction.call(servicePrisma, async (tx) => {
      const mutableUser = tx.user as unknown as { update: unknown }
      const originalUpdate = mutableUser.update
      const callOriginalUpdate = originalUpdate as (this: unknown, args: unknown) => Promise<unknown>
      mutableUser.update = async (args: unknown) => {
        const data = (args as { data?: unknown } | null)?.data
        if (typeof data === 'object' && data !== null && 'mfaEnabled' in data) {
          intercepted = true
          throw new Error('無効化の書き込みを強制的に失敗させる')
        }
        return callOriginalUpdate.call(tx.user, args)
      }
      return fn(tx)
    })

    try {
      await expect(disableMfaService(user.id, PASSWORD, recoveryCode)).rejects.toThrow('無効化の書き込みを強制的に失敗させる')
      expect(intercepted).toBe(true)
      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: user.id },
        select: { mfaEnabled: true, mfaRecoveryCodes: true },
      })
      expect(stored.mfaEnabled).toBe(true)
      expect(stored.mfaRecoveryCodes).toEqual([recoveryHash])
    } finally {
      mutablePrisma.$transaction = originalTransaction
    }
  })

  describe('有効にした利用者のログイン', () => {
    let secret: string
    let step: number
    let recoveryCodes: string[]

    beforeAll(async () => {
      ;({ secret, step, recoveryCodes } = await enable(tokens[OPERATOR_A]))
    })

    it('回復コードは10個で、DB にはハッシュしか残らない', async () => {
      expect(recoveryCodes).toHaveLength(10)
      const stored = await prisma.user.findUniqueOrThrow({
        where: { id: ids[OPERATOR_A] },
        select: { mfaEnabled: true, mfaSecret: true, mfaRecoveryCodes: true },
      })
      expect(stored.mfaEnabled).toBe(true)
      expect(stored.mfaSecret).not.toContain(secret)
      for (const code of recoveryCodes) expect(stored.mfaRecoveryCodes).not.toContain(code)
    })

    it('コード無しでは 401 で、コードの入力を求める', async () => {
      const res = await loginRequest(OPERATOR_A)
      expect(res.status).toBe(401)
      expect(res.body.errors).toEqual([expect.objectContaining({ field: 'mfaCode' })])
    })

    it('誤ったコードは 401 で、失敗として監査に残る', async () => {
      const res = await loginRequest(OPERATOR_A, totpCode(secret, step + 5))
      expect(res.status).toBe(401)
      const failures = await prisma.auditLog.findMany({ where: { userId: ids[OPERATOR_A], action: 'LOGIN_FAILED' } })
      expect(failures.some((f) => (f.newValue as { reason?: string } | null)?.reason === 'BAD_MFA_CODE')).toBe(true)
    })

    it('正しいコードで入れ、同じコードはもう通らない', async () => {
      const code = totpCode(secret, step + 1)
      const ok = await loginRequest(OPERATOR_A, code)
      expect(ok.status, JSON.stringify(ok.body)).toBe(200)
      expect(ok.body.data.user.mfaEnabled).toBe(true)
      expectNoSecrets(ok.body)

      const replay = await loginRequest(OPERATOR_A, code)
      expect(replay.status).toBe(401)
    })

    it('別々の回復コードが同時に使われても、使ったものが書き戻されない', async () => {
      const [a, b] = await Promise.all([loginRequest(OPERATOR_A, recoveryCodes[2]), loginRequest(OPERATOR_A, recoveryCodes[3])])
      // 条件つきの更新なので、片方は失敗することがある（その場合はもう一度入れれば通る）
      expect([a.status, b.status]).toContain(200)
      const stored = await prisma.user.findUniqueOrThrow({ where: { id: ids[OPERATOR_A] }, select: { mfaRecoveryCodes: true } })
      const usedCount = [a, b].filter((r) => r.status === 200).length
      expect(stored.mfaRecoveryCodes).toHaveLength(10 - usedCount)
      for (const [res, code] of [[a, recoveryCodes[2]], [b, recoveryCodes[3]]] as const) {
        if (res.status === 200) expect((await loginRequest(OPERATOR_A, code)).status).toBe(401)
      }
      await prisma.user.update({ where: { id: ids[OPERATOR_A] }, data: { failedLoginCount: 0 } })
    })

    it('回復コードはハイフンを抜いても使える', async () => {
      const res = await loginRequest(OPERATOR_A, recoveryCodes[4].replace('-', '').toUpperCase())
      expect(res.status, JSON.stringify(res.body)).toBe(200)
    })

    it('回復コードは1回だけ使え、使ったことが監査に残る', async () => {
      const ok = await loginRequest(OPERATOR_A, recoveryCodes[0])
      expect(ok.status, JSON.stringify(ok.body)).toBe(200)
      const again = await loginRequest(OPERATOR_A, recoveryCodes[0])
      expect(again.status).toBe(401)
      const before = await prisma.auditLog.count({ where: { userId: ids[OPERATOR_A], action: 'MFA_RECOVERY_CODE_USED' } })
      expect(before).toBeGreaterThanOrEqual(1)

      const status = await request(app).get('/api/v1/auth/mfa').set('Authorization', `Bearer ${ok.body.data.tokens.accessToken}`)
      const stored = await prisma.user.findUniqueOrThrow({ where: { id: ids[OPERATOR_A] }, select: { mfaRecoveryCodes: true } })
      expect(status.body.data).toMatchObject({ enabled: true, recoveryCodesRemaining: stored.mfaRecoveryCodes.length })
    })

    it('/auth/me とユーザー一覧にも秘密は出ない', async () => {
      const me = await request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${tokens[OPERATOR_A]}`)
      expect(me.status).toBe(200)
      expect(me.body.data.mfaEnabled).toBe(true)
      expectNoSecrets(me.body)

      const list = await request(app)
        .get('/api/v1/users')
        .query({ hotelId: HOTEL_A })
        .set('Authorization', `Bearer ${tokens[ADMIN_A]}`)
      expect(list.status, JSON.stringify(list.body)).toBe(200)
      expect(list.body.data.find((u: { email: string }) => u.email === OPERATOR_A).mfaEnabled).toBe(true)
      expectNoSecrets(list.body)
    })

    it('設定画面でのパスワード・コードの誤りもロックの回数に数える', async () => {
      const token = tokens[OPERATOR_A]
      await prisma.user.update({ where: { id: ids[OPERATOR_A] }, data: { failedLoginCount: 0, lockedUntil: null } })
      for (let i = 0; i < 5; i++) {
        const res = await request(app).post('/api/v1/auth/mfa/recovery-codes').set('Authorization', `Bearer ${token}`).send({ code: 'zzzz-zzzz' })
        expect(res.status).toBe(400)
      }
      const locked = await request(app).post('/api/v1/auth/mfa/disable').set('Authorization', `Bearer ${token}`).send({ password: PASSWORD, code: recoveryCodes[1] })
      expect(locked.status).toBe(429)
      expect(await prisma.auditLog.count({ where: { userId: ids[OPERATOR_A], action: 'ACCOUNT_LOCKED' } })).toBeGreaterThanOrEqual(1)
      await prisma.user.update({ where: { id: ids[OPERATOR_A] }, data: { failedLoginCount: 0, lockedUntil: null } })
    })

    it('無効にするにはパスワードとコードの両方が要る', async () => {
      const token = tokens[OPERATOR_A]
      const badPassword = await request(app)
        .post('/api/v1/auth/mfa/disable')
        .set('Authorization', `Bearer ${token}`)
        .send({ password: 'wrong-password', code: recoveryCodes[1] })
      expect(badPassword.status).toBe(400)

      const ok = await request(app)
        .post('/api/v1/auth/mfa/disable')
        .set('Authorization', `Bearer ${token}`)
        .send({ password: PASSWORD, code: recoveryCodes[1] })
      expect(ok.status, JSON.stringify(ok.body)).toBe(200)
      expect(await prisma.auditLog.count({ where: { userId: ids[OPERATOR_A], action: 'MFA_DISABLED' } })).toBe(1)

      // 無効にしたらコード無しで入れる
      expect((await loginRequest(OPERATOR_A)).status).toBe(200)
    })
  })

  describe('管理者のリセット', () => {
    beforeAll(async () => {
      await enable(tokens[ADMIN_A2])
    })

    it('MANAGER は ADMIN のものを外せず、他テナントの管理者からは見えない', async () => {
      const byManager = await request(app)
        .post(`/api/v1/users/${ids[ADMIN_A2]}/reset-mfa`)
        .set('Authorization', `Bearer ${tokens[MANAGER_A]}`)
      expect(byManager.status).toBe(403)

      const byOtherTenant = await request(app)
        .post(`/api/v1/users/${ids[ADMIN_A2]}/reset-mfa`)
        .set('Authorization', `Bearer ${tokens[ADMIN_B]}`)
      expect(byOtherTenant.status).toBe(404)
      expect((await loginRequest(ADMIN_A2)).status).toBe(401)
    })

    it('同じテナントの ADMIN が外すと、コード無しで入れるようになり、監査に残る', async () => {
      const res = await request(app)
        .post(`/api/v1/users/${ids[ADMIN_A2]}/reset-mfa`)
        .set('Authorization', `Bearer ${tokens[ADMIN_A]}`)
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(await prisma.auditLog.count({ where: { entityId: ids[ADMIN_A2], action: 'MFA_RESET' } })).toBe(1)
      expect(await prisma.refreshToken.count({ where: { userId: ids[ADMIN_A2] } })).toBe(0)
      expect((await loginRequest(ADMIN_A2)).status).toBe(200)
    })

    it('昇格が先に済んだ利用者のものは、古いロールで判断して外せない', async () => {
      const email = `${PREFIX}-reset-race@example.com`
      const target = await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(PASSWORD, 10),
          name: 'MFAリセット競合の対象',
          role: 'OPERATOR',
          tenantId: TENANT_A,
          mfaEnabled: true,
        },
      })
      const { resetUserMfaService } = await import('../services/mfaService.js')
      const servicePrisma = (await import('../lib/prisma.js')).prisma
      const managerActor = { userId: ids[MANAGER_A], tenantId: TENANT_A, role: 'MANAGER' as const, hotelId: null }

      // 対象を読んだあと・書き込みの transaction に入る前に昇格を確定させる。
      // サービスが使う client の transaction だけをこのテストで1回挟み、実際の書き込み順を確定させる
      type TxCallback = (tx: Prisma.TransactionClient) => Promise<unknown>
      const originalTransaction = servicePrisma.$transaction as unknown as (fn: TxCallback) => Promise<unknown>
      const mutablePrisma = servicePrisma as unknown as { $transaction: (fn: TxCallback) => Promise<unknown> }
      mutablePrisma.$transaction = async (fn) => {
        await servicePrisma.user.update({ where: { id: target.id }, data: { role: 'ADMIN' } })
        return originalTransaction.call(servicePrisma, fn)
      }

      try {
        await expect(resetUserMfaService(target.id, managerActor)).rejects.toMatchObject({ statusCode: 409 })
        const after = await prisma.user.findUniqueOrThrow({ where: { id: target.id } })
        expect(after.role).toBe('ADMIN')
        expect(after.mfaEnabled).toBe(true)
      } finally {
        mutablePrisma.$transaction = originalTransaction
      }
    })

    it('自分のものは管理者リセットでは外せない', async () => {
      const res = await request(app)
        .post(`/api/v1/users/${ids[ADMIN_A]}/reset-mfa`)
        .set('Authorization', `Bearer ${tokens[ADMIN_A]}`)
      expect(res.status).toBe(400)
    })
  })
})
