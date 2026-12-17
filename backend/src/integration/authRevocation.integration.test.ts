import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient } from '@prisma/client'
import { generateAccessToken, hashToken } from '../lib/auth.js'
import { registerFailedAttempt } from '../services/accountLockout.js'

// 無効化・降格・テナント停止の即時反映と、アカウント単位のロックアウト（#78）の統合テスト。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス rvtest）で検証する。
// 各テストの前にユーザーとテナントの状態を初期値へ戻す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'rvtest'
const TENANT = `${PREFIX}-tenant`
const HOTEL = `${PREFIX}-hotel`
const PASSWORD = 'Test1234'
const MANAGER_EMAIL = `${PREFIX}-manager@example.com`

describeIntegration('無効化・降格・テナント停止の即時反映（#78）', () => {
  let app: Express
  let prisma: PrismaClient

  async function cleanup() {
    const users = await prisma.user.findMany({
      where: { email: { startsWith: PREFIX } },
      select: { id: true },
    })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: TENANT }, { userId: { in: users.map((u) => u.id) } }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: TENANT } })
  }

  async function login() {
    const res = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: MANAGER_EMAIL, password: PASSWORD })
    expect(res.status, JSON.stringify(res.body)).toBe(200)
    return res.body.data.tokens as { accessToken: string; refreshToken: string }
  }

  function getMe(accessToken: string) {
    return request(app).get('/api/v1/auth/me').set('Authorization', `Bearer ${accessToken}`)
  }

  beforeAll(async () => {
    const appModule = await import('../app.js')
    app = appModule.app as unknown as Express
    prisma = new PrismaClient()

    await cleanup()
    await prisma.tenant.create({ data: { id: TENANT, code: TENANT, name: '失効テストテナント' } })
    await prisma.hotel.create({
      data: { id: HOTEL, tenantId: TENANT, name: '失効テストホテル', totalRooms: 50 },
    })
    await prisma.user.create({
      data: {
        email: MANAGER_EMAIL,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '失効テストマネージャー',
        role: 'MANAGER',
        tenantId: TENANT,
        hotelId: HOTEL,
      },
    })
  })

  beforeEach(async () => {
    await prisma.tenant.update({ where: { id: TENANT }, data: { isActive: true } })
    await prisma.user.update({
      where: { email: MANAGER_EMAIL },
      data: { isActive: true, role: 'MANAGER', failedLoginCount: 0, lockedUntil: null },
    })
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  it('無効化した直後から、発行済みのアクセストークンが 401 になる', async () => {
    const { accessToken } = await login()
    expect((await getMe(accessToken)).status).toBe(200)

    await prisma.user.update({ where: { email: MANAGER_EMAIL }, data: { isActive: false } })

    expect((await getMe(accessToken)).status).toBe(401)
  })

  it('無効化とリフレッシュが重なっても、回転でできたトークンを残さない', async () => {
    const { refreshToken } = await login()
    const user = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })
    const stored = await prisma.refreshToken.findFirstOrThrow({
      where: { userId: user.id, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    })

    // 回転が旧トークンの行ロックで待つ間に無効化を始める。
    // 正しく直列化されていれば、無効化側の削除は回転でできた新しいトークンも消す
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "RefreshToken" SET "createdAt" = "createdAt" WHERE "id" = ${stored.id}`
      lockAcquired()
      await release
    })
    await acquired

    try {
      const { refreshTokenService } = await import('../services/authService.js')
      const { updateUserService } = await import('../services/usersService.js')
      const refreshPromise = refreshTokenService(refreshToken)
      await new Promise((resolve) => setTimeout(resolve, 200))
      const deactivatePromise = updateUserService(user.id, { isActive: false }, {
        userId: `${PREFIX}-platform-actor`,
        tenantId: null,
        role: 'PLATFORM_ADMIN' as const,
        hotelId: null,
      })
      await new Promise((resolve) => setTimeout(resolve, 100))
      releaseLock()

      const [refreshResult, deactivateResult] = await Promise.allSettled([refreshPromise, deactivatePromise])
      await lockTx

      expect(refreshResult.status).toBe('fulfilled')
      expect(deactivateResult.status).toBe('fulfilled')
      expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(0)
    } finally {
      releaseLock()
    }
  })

  it('全端末ログアウトとリフレッシュが重なっても、回転でできたトークンを残さない', async () => {
    const { refreshToken } = await login()
    const user = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })
    const stored = await prisma.refreshToken.findFirstOrThrow({
      where: { userId: user.id, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    })

    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "RefreshToken" SET "createdAt" = "createdAt" WHERE "id" = ${stored.id}`
      lockAcquired()
      await release
    })
    await acquired

    try {
      const { refreshTokenService, logoutAllService } = await import('../services/authService.js')
      const refreshPromise = refreshTokenService(refreshToken)
      await new Promise((resolve) => setTimeout(resolve, 200))
      const logoutPromise = logoutAllService({ userId: user.id, tenantId: TENANT })
      await new Promise((resolve) => setTimeout(resolve, 100))
      releaseLock()

      const [refreshResult, logoutResult] = await Promise.allSettled([refreshPromise, logoutPromise])
      await lockTx

      expect(refreshResult.status).toBe('fulfilled')
      expect(logoutResult.status).toBe('fulfilled')
      expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(0)
    } finally {
      releaseLock()
    }
  })

  it('端末ログアウトは、回転でできた同じ端末のリフレッシュトークンも消す', async () => {
    const { accessToken, refreshToken } = await login()
    const { refreshTokenService } = await import('../services/authService.js')
    const rotated = await refreshTokenService(refreshToken)

    const logout = await request(app)
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${accessToken}`)
      .send({ refreshToken })
    expect(logout.status, JSON.stringify(logout.body)).toBe(200)

    const retry = await request(app)
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: rotated.tokens.refreshToken })
    expect(retry.status, JSON.stringify(retry.body)).toBe(401)
  })

  it('端末ログアウトとリフレッシュが重なっても、回転でできたトークンを残さない', async () => {
    const { refreshToken } = await login()
    const user = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })
    const stored = await prisma.refreshToken.findFirstOrThrow({
      where: { userId: user.id, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    })

    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "RefreshToken" SET "createdAt" = "createdAt" WHERE "id" = ${stored.id}`
      lockAcquired()
      await release
    })
    await acquired

    try {
      const { refreshTokenService, logoutService } = await import('../services/authService.js')
      const refreshPromise = refreshTokenService(refreshToken)
      await new Promise((resolve) => setTimeout(resolve, 200))
      const logoutPromise = logoutService(refreshToken, { userId: user.id, tenantId: TENANT })
      await new Promise((resolve) => setTimeout(resolve, 100))
      releaseLock()

      const [refreshResult, logoutResult] = await Promise.allSettled([refreshPromise, logoutPromise])
      await lockTx

      expect(refreshResult.status).toBe('fulfilled')
      expect(logoutResult.status).toBe('fulfilled')
      expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null, sessionId: stored.sessionId } })).toBe(0)
    } finally {
      releaseLock()
    }
  })

  it('降格した直後から、発行済みのアクセストークンでも降格後の権限になる', async () => {
    const { accessToken } = await login()
    const updateStrategy = () =>
      request(app)
        .put('/api/v1/pricing/strategy')
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ hotelId: HOTEL, weightOccupancy: 50, weightAdr: 30, weightCompetitor: 20 })

    expect((await updateStrategy()).status).toBe(200)

    await prisma.user.update({ where: { email: MANAGER_EMAIL }, data: { role: 'OPERATOR' } })

    expect((await updateStrategy()).status).toBe(403)
  })

  it('テナント停止とリフレッシュが重なっても、回転でできたトークンを残さない', async () => {
    const { refreshToken } = await login()
    const user = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })
    const stored = await prisma.refreshToken.findFirstOrThrow({
      where: { userId: user.id, revokedAt: null },
      orderBy: { createdAt: 'desc' },
    })

    // 回転が旧トークンの行ロックで待つ間に停止を始める。
    // 停止が User をまたずに RefreshToken だけ消すと、削除の読み取り時点より後にできた新しいトークンを残す
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "RefreshToken" SET "createdAt" = "createdAt" WHERE "id" = ${stored.id}`
      lockAcquired()
      await release
    })
    await acquired

    try {
      const { refreshTokenService } = await import('../services/authService.js')
      const { updateTenantService } = await import('../services/tenantsService.js')
      const refreshPromise = refreshTokenService(refreshToken)
      await new Promise((resolve) => setTimeout(resolve, 200))
      const suspendPromise = updateTenantService(TENANT, { isActive: false })
      await new Promise((resolve) => setTimeout(resolve, 100))
      releaseLock()

      const [refreshResult, suspendResult] = await Promise.allSettled([refreshPromise, suspendPromise])
      await lockTx

      expect(suspendResult.status).toBe('fulfilled')
      if (refreshResult.status === 'rejected') {
        expect((refreshResult.reason as { statusCode?: number }).statusCode).toBe(401)
      }
      expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(0)
    } finally {
      releaseLock()
    }
  })

  it('テナント停止の確定前に読んだ契約状態でユーザーを作らない', async () => {
    const email = `${PREFIX}-register-during-suspend@example.com`

    // 停止の更新がコミット前の Tenant 行ロックを保持している間に登録を始める。
    // 登録側が Tenant をロックせず作成まで進むと、停止済みテナントにユーザーが残る
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "Tenant" SET "isActive" = false WHERE "id" = ${TENANT}`
      lockAcquired()
      await release
    })
    await acquired

    try {
      const { registerService } = await import('../services/authService.js')
      const actor = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })
      const registration = registerService(
        { email, password: 'Created1234!', name: '停止と同時登録', role: 'ADMIN', tenantId: TENANT },
        { userId: actor.id, tenantId: null, role: 'PLATFORM_ADMIN', hotelId: null }
      )
      await new Promise((resolve) => setTimeout(resolve, 200))
      releaseLock()

      await expect(registration).rejects.toMatchObject({ statusCode: 400, message: '契約停止中のテナントにはユーザーを作成できません' })
      await lockTx
      expect(await prisma.user.findUnique({ where: { email } })).toBeNull()
    } finally {
      releaseLock()
    }
  })

  it('テナント停止とログインが重なっても、新しいトークンを残さない', async () => {
    const user = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })
    await prisma.refreshToken.deleteMany({ where: { userId: user.id } })

    // ログインがコミット前の active を読めるよう、停止を未コミットのまま保持する。
    // トークン発行側が契約状態を読み直さないと、停止の確定後に新しいトークンだけが残る
    let releaseLock!: () => void
    let lockAcquired!: () => void
    const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
    const release = new Promise<void>((resolve) => { releaseLock = resolve })
    const lockTx = prisma.$transaction(async (tx) => {
      await tx.$executeRaw`UPDATE "Tenant" SET "isActive" = false WHERE "id" = ${TENANT}`
      lockAcquired()
      await release
    })
    await acquired

    try {
      const { loginService } = await import('../services/authService.js')
      const loginPromise = loginService({ email: MANAGER_EMAIL, password: PASSWORD })
      await new Promise((resolve) => setTimeout(resolve, 200))
      releaseLock()

      await expect(loginPromise).rejects.toMatchObject({ statusCode: 401 })
      await lockTx
      expect(await prisma.refreshToken.count({ where: { userId: user.id, revokedAt: null } })).toBe(0)
    } finally {
      releaseLock()
      await lockTx.catch(() => undefined)
    }
  })

  it('テナントを停止すると、アクセストークン・リフレッシュ・ログインのすべてが失敗する', async () => {
    const { accessToken, refreshToken } = await login()

    await prisma.tenant.update({ where: { id: TENANT }, data: { isActive: false } })

    expect((await getMe(accessToken)).status).toBe(401)

    const refreshed = await request(app).post('/api/v1/auth/refresh').send({ refreshToken })
    expect(refreshed.status).toBe(401)

    const loggedIn = await request(app)
      .post('/api/v1/auth/login')
      .send({ email: MANAGER_EMAIL, password: PASSWORD })
    expect(loggedIn.status).toBe(401)
    // 停止中であることは漏らさず、通常の失敗と同じ文言にする
    expect(loggedIn.body.error).toBe('メールアドレスまたはパスワードが正しくありません')
  })

  it('パスワードを変えた直後から、以前のアクセストークンが 401 になる', async () => {
    const email = `${PREFIX}-password@example.com`
    const user = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '失効テストパスワード',
        role: 'MANAGER',
        tenantId: TENANT,
        hotelId: HOTEL,
      },
    })
    try {
      const loggedIn = await request(app).post('/api/v1/auth/login').send({ email, password: PASSWORD })
      expect(loggedIn.status, JSON.stringify(loggedIn.body)).toBe(200)
      const oldAccessToken = loggedIn.body.data.tokens.accessToken as string
      expect((await getMe(oldAccessToken)).status).toBe(200)

      const changed = await request(app)
        .put('/api/v1/auth/password')
        .set('Authorization', `Bearer ${oldAccessToken}`)
        .send({ currentPassword: PASSWORD, newPassword: 'Changed1234!' })
      expect(changed.status, JSON.stringify(changed.body)).toBe(200)

      expect((await getMe(oldAccessToken)).status).toBe(401)
      const newAccessToken = changed.body.data.tokens.accessToken as string
      expect((await getMe(newAccessToken)).status).toBe(200)
    } finally {
      await prisma.user.deleteMany({ where: { id: user.id } })
    }
  })

  it('全デバイスからログアウトした直後から、発行済みのアクセストークンが 401 になる', async () => {
    const { accessToken } = await login()
    expect((await getMe(accessToken)).status).toBe(200)

    const loggedOut = await request(app).post('/api/v1/auth/logout-all').set('Authorization', `Bearer ${accessToken}`)
    expect(loggedOut.status, JSON.stringify(loggedOut.body)).toBe(200)

    expect((await getMe(accessToken)).status).toBe(401)
  })

  it('管理者が多要素認証を外した直後から、その利用者のアクセストークンが 401 になる', async () => {
    const email = `${PREFIX}-mfa-reset@example.com`
    const target = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '失効テストMFA',
        role: 'OPERATOR',
        tenantId: TENANT,
        hotelId: HOTEL,
        mfaEnabled: true,
      },
    })
    try {
      const targetAccessToken = generateAccessToken(target)
      expect((await getMe(targetAccessToken)).status).toBe(200)
      const { accessToken: managerToken } = await login()

      const reset = await request(app)
        .post(`/api/v1/users/${target.id}/reset-mfa`)
        .set('Authorization', `Bearer ${managerToken}`)
      expect(reset.status, JSON.stringify(reset.body)).toBe(200)

      expect((await getMe(targetAccessToken)).status).toBe(401)
    } finally {
      await prisma.user.deleteMany({ where: { id: target.id } })
    }
  })

  it('利用者を無効化して再有効化しても、失効前のアクセストークンは復活しない', async () => {
    const email = `${PREFIX}-reactivate@example.com`
    const target = await prisma.user.create({
      data: {
        email,
        password: await bcrypt.hash(PASSWORD, 10),
        name: '失効テスト再有効化',
        role: 'OPERATOR',
        tenantId: TENANT,
        hotelId: HOTEL,
      },
    })
    try {
      const targetAccessToken = generateAccessToken(target)
      expect((await getMe(targetAccessToken)).status).toBe(200)
      const { accessToken: managerToken } = await login()

      const disabled = await request(app)
        .put(`/api/v1/users/${target.id}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ isActive: false })
      expect(disabled.status, JSON.stringify(disabled.body)).toBe(200)
      expect((await getMe(targetAccessToken)).status).toBe(401)

      const enabled = await request(app)
        .put(`/api/v1/users/${target.id}`)
        .set('Authorization', `Bearer ${managerToken}`)
        .send({ isActive: true })
      expect(enabled.status, JSON.stringify(enabled.body)).toBe(200)
      expect((await getMe(targetAccessToken)).status).toBe(401)
    } finally {
      await prisma.user.deleteMany({ where: { id: target.id } })
    }
  })

  it('盗用されたリフレッシュトークンの再利用を検知したら、発行済みのアクセストークンも 401 にする', async () => {
    const { accessToken, refreshToken } = await login()
    const rotated = await request(app).post('/api/v1/auth/refresh').send({ refreshToken })
    expect(rotated.status, JSON.stringify(rotated.body)).toBe(200)
    expect((await getMe(accessToken)).status).toBe(200)

    // 回転直後の再提示は複数タブの競合と区別できないため、猶予を過ぎたことにして盗用として確かめる
    await prisma.refreshToken.updateMany({
      where: { tokenHash: hashToken(refreshToken) },
      data: { revokedAt: new Date(Date.now() - 11_000) },
    })
    const reused = await request(app).post('/api/v1/auth/refresh').send({ refreshToken })
    expect(reused.status).toBe(401)

    expect((await getMe(accessToken)).status).toBe(401)
    const rotatedAccessToken = rotated.body.data.tokens.accessToken as string
    expect((await getMe(rotatedAccessToken)).status).toBe(401)
  })

  describe('アカウント単位のロックアウト', () => {
    function attempt(password: string) {
      return request(app).post('/api/v1/auth/login').send({ email: MANAGER_EMAIL, password })
    }

    it('5回連続で失敗するとロックされ、正しいパスワードでも同じ文言で失敗する', async () => {
      for (let i = 0; i < 5; i++) {
        const failure = await attempt('WrongPass1')
        expect(failure.status, JSON.stringify(failure.body)).toBe(401)
      }

      const res = await attempt(PASSWORD)
      expect(res.status).toBe(401)
      expect(res.body.error).toBe('メールアドレスまたはパスワードが正しくありません')

      const user = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })
      expect(user.lockedUntil!.getTime()).toBeGreaterThan(Date.now())
      const locked = await prisma.auditLog.findFirst({
        where: { userId: user.id, action: 'ACCOUNT_LOCKED' },
      })
      expect(locked).not.toBeNull()
    })

    it('上限に同時に届いた失敗でもロックの監査は1件だけで回数を残さない', async () => {
      const user = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })
      await prisma.user.update({ where: { id: user.id }, data: { failedLoginCount: 4, lockedUntil: null } })
      const before = await prisma.auditLog.count({ where: { userId: user.id, action: 'ACCOUNT_LOCKED' } })

      await Promise.all([
        registerFailedAttempt({ id: user.id, tenantId: user.tenantId, email: user.email }),
        registerFailedAttempt({ id: user.id, tenantId: user.tenantId, email: user.email }),
      ])

      const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })
      expect(after.failedLoginCount).toBe(0)
      expect(after.lockedUntil!.getTime()).toBeGreaterThan(Date.now())
      expect(await prisma.auditLog.count({ where: { userId: user.id, action: 'ACCOUNT_LOCKED' } })).toBe(before + 1)
    })

    it('ロック中に遅れて届いた失敗は回数に足さない', async () => {
      const user = await prisma.user.findUniqueOrThrow({ where: { email: MANAGER_EMAIL } })
      await prisma.user.update({
        where: { id: user.id },
        data: { failedLoginCount: 0, lockedUntil: new Date(Date.now() + 60_000) },
      })

      await registerFailedAttempt({ id: user.id, tenantId: user.tenantId, email: user.email })

      const after = await prisma.user.findUniqueOrThrow({ where: { id: user.id } })
      expect(after.failedLoginCount).toBe(0)
    })

    it('上限未満の失敗は成功ログインで数え直しになる', async () => {
      for (let i = 0; i < 4; i++) {
        const failure = await attempt('WrongPass1')
        expect(failure.status, JSON.stringify(failure.body)).toBe(401)
      }
      expect((await attempt(PASSWORD)).status).toBe(200)
      for (let i = 0; i < 4; i++) {
        const failure = await attempt('WrongPass1')
        expect(failure.status, JSON.stringify(failure.body)).toBe(401)
      }
      // 通算8回失敗しているが、成功で数え直しているのでロックされていない
      expect((await attempt(PASSWORD)).status).toBe(200)
    })

    it('ロックの期限が過ぎれば正しいパスワードでログインできる', async () => {
      await prisma.user.update({
        where: { email: MANAGER_EMAIL },
        data: { lockedUntil: new Date(Date.now() - 1_000) },
      })
      expect((await attempt(PASSWORD)).status).toBe(200)
    })
  })

  // レート制限の状態はアプリ内のメモリに残るため、このファイルの最後に置く
  describe('トークン更新のレート制限', () => {
    it('15分に60回を超えると 429 になる', async () => {
      const statuses: number[] = []
      for (let i = 0; i < 61; i++) {
        const res = await request(app).post('/api/v1/auth/refresh').send({ refreshToken: `invalid-${i}` })
        expect([401, 429], JSON.stringify(res.body)).toContain(res.status)
        statuses.push(res.status)
      }
      // 同じファイルの前のテストでも更新を呼んでいるので、429 になる位置は厳密には決めない。
      // 上限までは通常どおり 401 を返し、上限を超えたら 429 に切り替わることを確かめる
      const firstLimited = statuses.indexOf(429)
      expect(firstLimited).toBeGreaterThanOrEqual(55)
      expect(statuses.slice(0, firstLimited).every((status) => status === 401)).toBe(true)
      expect(statuses.slice(firstLimited).every((status) => status === 429)).toBe(true)
    })
  })
})
