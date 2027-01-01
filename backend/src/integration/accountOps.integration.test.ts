import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest'
import request from 'supertest'
import type { Express } from 'express'
import bcrypt from 'bcryptjs'
import { PrismaClient, type Prisma } from '@prisma/client'
import type { MemoryMailer } from '../lib/mailer.js'

// アカウント運用（#89）の統合テスト: パスワード変更・一時パスワードの発行・監査ログの閲覧。
// DATABASE_URL が無ければスキップし、専用テナント（プレフィクス actest）で検証する。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const PREFIX = 'actest'
const TENANT_A = `${PREFIX}-tenant-a`
const TENANT_B = `${PREFIX}-tenant-b`
const TENANT_NO_HOTEL = `${PREFIX}-tenant-no-hotel`
const HOTEL_A = `${PREFIX}-hotel-a`
const HOTEL_B = `${PREFIX}-hotel-b`
const PASSWORD = 'Test123456!'
const EMAILS = {
  admin: `${PREFIX}-admin@example.com`,
  manager: `${PREFIX}-manager@example.com`,
  operator: `${PREFIX}-operator@example.com`,
  selfService: `${PREFIX}-self@example.com`,
  otherAdmin: `${PREFIX}-admin-b@example.com`,
  platform: `${PREFIX}-platform@example.com`,
}

describeIntegration('アカウント運用（#89）', () => {
  let app: Express
  let prisma: PrismaClient
  // vitest.config.ts が MAIL_DRIVER=memory にしているので、送ったメールはここに貯まる
  let mailbox: MemoryMailer
  const tokens: Record<string, string> = {}
  const ids: Record<string, string> = {}

  async function login(email: string, password = PASSWORD) {
    return request(app).post('/api/v1/auth/login').send({ email, password })
  }
  const auth = (token: string) => ({ Authorization: `Bearer ${token}` })

  async function cleanup() {
    const users = await prisma.user.findMany({ where: { email: { startsWith: PREFIX } }, select: { id: true } })
    await prisma.auditLog.deleteMany({
      where: { OR: [{ tenantId: { in: [TENANT_A, TENANT_B, TENANT_NO_HOTEL] } }, { userId: { in: users.map((u) => u.id) } }, { action: 'PLATFORM_TEST' }] },
    })
    await prisma.user.deleteMany({ where: { email: { startsWith: PREFIX } } })
    await prisma.tenant.deleteMany({ where: { id: { in: [TENANT_A, TENANT_B, TENANT_NO_HOTEL] } } })
  }

  beforeAll(async () => {
    const appModule = await import('../app.js')
    app = appModule.app as unknown as Express
    mailbox = (await import('../lib/mailer.js')).mailer as MemoryMailer
    prisma = new PrismaClient()
    await cleanup()

    const password = await bcrypt.hash(PASSWORD, 10)
    for (const [tenantId, hotelId] of [
      [TENANT_A, HOTEL_A],
      [TENANT_B, HOTEL_B],
    ] as const) {
      await prisma.tenant.create({ data: { id: tenantId, code: tenantId, name: tenantId } })
      await prisma.hotel.create({ data: { id: hotelId, tenantId, name: hotelId, totalRooms: 50 } })
    }
    await prisma.user.createMany({
      data: [
        { email: EMAILS.admin, password, name: '管理者', role: 'ADMIN', tenantId: TENANT_A },
        { email: EMAILS.manager, password, name: 'マネージャー', role: 'MANAGER', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.operator, password, name: 'オペレーター', role: 'OPERATOR', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.selfService, password, name: '本人', role: 'OPERATOR', tenantId: TENANT_A, hotelId: HOTEL_A },
        { email: EMAILS.otherAdmin, password, name: '他テナント管理者', role: 'ADMIN', tenantId: TENANT_B },
        { email: EMAILS.platform, password, name: '運営', role: 'PLATFORM_ADMIN' },
      ],
    })
    for (const [key, email] of Object.entries(EMAILS)) {
      const res = await login(email)
      tokens[key] = res.body.data.tokens.accessToken
      ids[key] = res.body.data.user.id
    }
  })

  afterAll(async () => {
    if (!prisma) return
    await cleanup()
    await prisma.$disconnect()
  })

  describe('本人のパスワード変更', () => {
    it('登録済みの8・9文字のパスワードは10文字規則の導入後もログインできる（AUTH-01）', async () => {
      const original = await prisma.user.findUniqueOrThrow({ where: { email: EMAILS.selfService } })
      try {
        for (const password of ['Short123', 'Short1234']) {
          await prisma.user.update({ where: { id: original.id }, data: { password: await bcrypt.hash(password, 10) } })
          expect((await login(EMAILS.selfService, password)).status).toBe(200)
        }
      } finally {
        await prisma.user.update({ where: { id: original.id }, data: { password: original.password } })
      }
    })

    it('現在のパスワードが違えば 400', async () => {
      const res = await request(app)
        .put('/api/v1/auth/password')
        .set(auth(tokens.selfService))
        .send({ currentPassword: 'Wrong1234', newPassword: 'NewPass123!' })
      expect(res.status).toBe(400)
      expect(res.body.errors[0].field).toBe('currentPassword')
    })

    it('変更すると他の端末のリフレッシュトークンは失効し、この端末には新しいトークンが返る', async () => {
      const other = await login(EMAILS.selfService)
      const otherRefresh = other.body.data.tokens.refreshToken

      const res = await request(app)
        .put('/api/v1/auth/password')
        .set(auth(tokens.selfService))
        .send({ currentPassword: PASSWORD, newPassword: 'NewPass123!' })
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      expect(res.body.data.tokens.refreshToken).toBeTruthy()

      expect((await request(app).post('/api/v1/auth/refresh').send({ refreshToken: otherRefresh })).status).toBe(401)
      expect((await request(app).post('/api/v1/auth/refresh').send({ refreshToken: res.body.data.tokens.refreshToken })).status).toBe(200)
      expect((await login(EMAILS.selfService, PASSWORD)).status).toBe(401)
      expect((await login(EMAILS.selfService, 'NewPass123!')).status).toBe(200)
    })
  })

  describe('一時パスワードの発行', () => {
    it('マネージャーは管理者を、誰も自分自身を対象にできず、他テナントのユーザーは存在しない扱い', async () => {
      // ホテル所属のマネージャーにとって、テナント全体の管理者は管理範囲の外（#79）なので 404
      expect((await request(app).post(`/api/v1/users/${ids.admin}/reset-password`).set(auth(tokens.manager))).status).toBe(404)
      expect((await request(app).post(`/api/v1/users/${ids.admin}/reset-password`).set(auth(tokens.admin))).status).toBe(400)
      expect((await request(app).post(`/api/v1/users/${ids.operator}/reset-password`).set(auth(tokens.otherAdmin))).status).toBe(404)
      expect((await request(app).post(`/api/v1/users/${ids.admin}/reset-password`).set(auth(tokens.operator))).status).toBe(403)
    })

    it('SMTP失敗時はパスワード・履歴・既存セッションを保持し、画面にも一時パスワードを返さない', async () => {
      const id = ids.operator
      const state = () => prisma.user.findUniqueOrThrow({
        where: { id },
        select: { password: true, passwordChangedAt: true, sessionVersion: true, mustChangePassword: true,
          passwordHistories: true, refreshTokens: true, failedLoginCount: true, lockedUntil: true },
      })
      const before = await state()
      const fail = vi.spyOn(mailbox, 'send').mockRejectedValueOnce(new Error('SMTP timeout'))
      try {
        const res = await request(app).post(`/api/v1/users/${id}/reset-password`).set(auth(tokens.manager))
        expect(res.status).toBe(503)
        expect(res.body.error).toContain('変更していません')
        expect(res.body.data).toBeUndefined()
        expect(fail).toHaveBeenCalledTimes(1)
        expect(JSON.stringify(await state()) === JSON.stringify(before)).toBe(true)
        expect(await prisma.auditLog.count({ where: { entityId: id, action: 'PASSWORD_RESET' } })).toBe(0)
        expect((await login(EMAILS.operator)).status).toBe(200)
      } finally {
        fail.mockRestore()
      }
    })

    it('発行した一時パスワードでログインすると、変更するまでパスワード変更以外の API が使えない', async () => {
      const res = await request(app).post(`/api/v1/users/${ids.operator}/reset-password`).set(auth(tokens.manager))
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      // メールで本人に届けたので、レスポンス（管理者の画面）には一時パスワードを含めない
      expect(res.body.data.emailSent).toBe(true)
      expect(res.body.data.temporaryPassword).toBeNull()
      const mail = [...mailbox.sent].reverse().find((m) => m.to === EMAILS.operator)
      expect(mail?.subject).toContain('一時パスワード')
      const temporary = mail!.text.match(/一時パスワード: (\S+)/)![1]
      expect(temporary).toMatch(/^(?=.*[A-Z])(?=.*[a-z])(?=.*[0-9])(?=.*[#$%&+=?@]).{12}$/)

      // 元のパスワードは使えない
      expect((await login(EMAILS.operator, PASSWORD)).status).toBe(401)

      const loggedIn = await login(EMAILS.operator, temporary)
      expect(loggedIn.status).toBe(200)
      expect(loggedIn.body.data.user.mustChangePassword).toBe(true)
      const token = loggedIn.body.data.tokens.accessToken

      expect((await request(app).get('/api/v1/hotels').set(auth(token))).status).toBe(403)
      expect((await request(app).get('/api/v1/auth/me').set(auth(token))).status).toBe(200)

      const changed = await request(app)
        .put('/api/v1/auth/password')
        .set(auth(token))
        .send({ currentPassword: temporary, newPassword: 'Operator99!' })
      expect(changed.status).toBe(200)
      expect(changed.body.data.user.mustChangePassword).toBe(false)
      expect((await request(app).get('/api/v1/hotels').set(auth(token))).status).toBe(401)
      const renewedToken = changed.body.data.tokens.accessToken as string
      expect((await request(app).get('/api/v1/hotels').set(auth(renewedToken))).status).toBe(200)
    })
  })

  describe('権限判断と同時更新', () => {
    it('ロール変更が重なっても、古いロールで判断した変更は片方だけ通る', async () => {
      const email = `${PREFIX}-role-race@example.com`
      const target = await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(PASSWORD, 10),
          name: '同時更新の対象',
          role: 'OPERATOR',
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
        },
      })
      const { updateUserService } = await import('../services/usersService.js')
      const adminActor = { userId: ids.admin, tenantId: TENANT_A, role: 'ADMIN' as const, hotelId: null }
      const managerActor = { userId: ids.manager, tenantId: TENANT_A, role: 'MANAGER' as const, hotelId: HOTEL_A }

      // 行ロックを先に取り、両方が OPERATOR の古い行を読んでから書き込みを待つ順序を作る
      let releaseLock!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
      const release = new Promise<void>((resolve) => { releaseLock = resolve })
      const lockTx = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "User" SET "updatedAt" = "updatedAt" WHERE "id" = ${target.id}`
        lockAcquired()
        await release
      })
      await acquired

      try {
        const adminUpdate = updateUserService(target.id, { role: 'ADMIN' }, adminActor)
        await new Promise((resolve) => setTimeout(resolve, 50))
        const managerUpdate = updateUserService(target.id, { role: 'MANAGER' }, managerActor)
        await new Promise((resolve) => setTimeout(resolve, 50))
        releaseLock()
        const results = await Promise.allSettled([adminUpdate, managerUpdate])
        await lockTx

        // 先にロールが変わったあと、後の更新は読んだ時点の OPERATOR を前提にできない
        expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1)
        const after = await prisma.user.findUniqueOrThrow({ where: { id: target.id } })
        expect(['ADMIN', 'MANAGER']).toContain(after.role)
      } finally {
        releaseLock()
      }
    })

    it('同時更新では、監査に渡す更新前を直前の値から読む', async () => {
      const email = `${PREFIX}-before-race@example.com`
      const target = await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(PASSWORD, 10),
          name: '最初の名前',
          role: 'OPERATOR',
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
        },
      })
      const { updateUserService } = await import('../services/usersService.js')
      const adminActor = { userId: ids.admin, tenantId: TENANT_A, role: 'ADMIN' as const, hotelId: null }

      let releaseLock!: () => void
      let lockAcquired!: () => void
      const acquired = new Promise<void>((resolve) => { lockAcquired = resolve })
      const release = new Promise<void>((resolve) => { releaseLock = resolve })
      const lockTx = prisma.$transaction(async (tx) => {
        await tx.$executeRaw`UPDATE "User" SET "updatedAt" = "updatedAt" WHERE "id" = ${target.id}`
        lockAcquired()
        await release
      })
      await acquired

      try {
        const first = updateUserService(target.id, { name: '先に保存した名前' }, adminActor)
        const second = updateUserService(target.id, { name: 'あとで保存した名前' }, adminActor)
        await new Promise((resolve) => setTimeout(resolve, 50))
        releaseLock()
        const results = await Promise.all([first, second])
        await lockTx

        // 直列化されるので、片方は初期値から、もう片方は先に確定した名前からの更新として返る。
        // 両方が初期値を before に持つと、後から書いた監査ログの oldValue が実際の直前とずれる
        expect(results.filter((r) => r.before.name === '最初の名前')).toHaveLength(1)
        const firstWritten = results.find((r) => r.before.name === '最初の名前')!.after.name
        expect(results.some((r) => r.before.name === firstWritten)).toBe(true)
        expect(results.map((r) => r.after.name).sort()).toEqual(['あとで保存した名前', '先に保存した名前'])
      } finally {
        releaseLock()
      }
    })

    it('昇格が先に済んだ利用者には、古いロールで判断した一時パスワードを発行しない', async () => {
      const email = `${PREFIX}-reset-race@example.com`
      const target = await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(PASSWORD, 10),
          name: '発行競合の対象',
          role: 'OPERATOR',
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
        },
      })
      const { resetUserPasswordService } = await import('../services/usersService.js')
      const servicePrisma = (await import('../lib/prisma.js')).prisma
      const managerActor = { userId: ids.manager, tenantId: TENANT_A, role: 'MANAGER' as const, hotelId: HOTEL_A }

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
        await expect(resetUserPasswordService(target.id, managerActor)).rejects.toMatchObject({ statusCode: 409 })
        const after = await prisma.user.findUniqueOrThrow({ where: { id: target.id } })
        expect(after.role).toBe('ADMIN')
        expect(after.mustChangePassword).toBe(false)
      } finally {
        mutablePrisma.$transaction = originalTransaction
      }
    })
  })

  describe('パスワードの履歴（直近3世代）', () => {
    const EMAIL = `${PREFIX}-history@example.com`
    let token = ''
    let userId = ''
    const change = (currentPassword: string, newPassword: string) =>
      request(app).put('/api/v1/auth/password').set(auth(token)).send({ currentPassword, newPassword })

    beforeAll(async () => {
      const user = await prisma.user.create({
        data: { email: EMAIL, password: await bcrypt.hash('Gen1pass!!', 10), name: '履歴', role: 'OPERATOR', tenantId: TENANT_A, hotelId: HOTEL_A },
      })
      userId = user.id
      token = (await login(EMAIL, 'Gen1pass!!')).body.data.tokens.accessToken
    })

    it('今と直前2回のパスワードには戻せず、4世代前なら使える', async () => {
      for (const [from, to] of [['Gen1pass!!', 'Gen2pass!!'], ['Gen2pass!!', 'Gen3pass!!']]) {
        const res = await change(from, to)
        expect(res.status, JSON.stringify(res.body)).toBe(200)
        token = res.body.data.tokens.accessToken
      }
      // 今 = Gen3、直前 = Gen2・Gen1
      for (const reused of ['Gen1pass!!', 'Gen2pass!!']) {
        const res = await change('Gen3pass!!', reused)
        expect(res.status).toBe(400)
        expect(res.body.errors).toEqual([{ field: 'newPassword', message: '直近3回分のパスワードは使えません' }])
      }
      const res = await change('Gen3pass!!', 'Gen4pass!!')
      expect(res.status).toBe(200)
      token = res.body.data.tokens.accessToken
      // 今 = Gen4、直前 = Gen3・Gen2。Gen1 は3世代の外なので使える
      expect(await prisma.passwordHistory.count({ where: { userId } })).toBe(2)
      const back = await change('Gen4pass!!', 'Gen1pass!!')
      expect(back.status, JSON.stringify(back.body)).toBe(200)
      token = back.body.data.tokens.accessToken
    })

    it('管理者の一時パスワードは世代に数えず、元のパスワードには戻せない', async () => {
      // 今 = Gen1、直前 = Gen4・Gen3
      const issued = await request(app).post(`/api/v1/users/${userId}/reset-password`).set(auth(tokens.admin))
      expect(issued.status, JSON.stringify(issued.body)).toBe(200)
      const mail = [...mailbox.sent].reverse().find((m) => m.to === EMAIL)
      const temporary = issued.body.data.temporaryPassword ?? mail!.text.match(/一時パスワード: (\S+)/)![1]
      token = (await login(EMAIL, temporary)).body.data.tokens.accessToken
      // 一時パスワードを発行する前の Gen1 は履歴に入っている
      expect((await change(temporary, 'Gen1pass!!')).status).toBe(400)
      const ok = await change(temporary, 'Gen5pass!!')
      expect(ok.status, JSON.stringify(ok.body)).toBe(200)
      // 履歴は Gen1・Gen4（一時パスワードは入らない）
      token = ok.body.data.tokens.accessToken
      expect((await change('Gen5pass!!', 'Gen4pass!!')).status).toBe(400)
      expect(await prisma.passwordHistory.count({ where: { userId } })).toBe(2)
    })

    it('同時に2回変えても片方だけ通り、履歴に同じパスワードが2回入らない', async () => {
      // 今 = Gen5
      const results = await Promise.all([change('Gen5pass!!', 'Gen6pass!!'), change('Gen5pass!!', 'Gen7pass!!')])
      const statuses = results.map((r) => r.status).sort()
      expect(statuses[0]).toBe(200)
      // 後の方は失効したトークン（401）か、「別の操作で変わった」（409）か、今のパスワードが合わない（400）
      expect([400, 401, 409]).toContain(statuses[1])
      const history = await prisma.passwordHistory.findMany({ where: { userId } })
      expect(new Set(history.map((h) => h.passwordHash)).size).toBe(history.length)
    })
  })

  describe('パスワードの有効期限（チェックシート 22-5）', () => {
    it('最後の変更から90日を過ぎたらログインはできるが、変更するまでほかの API は使えない', async () => {
      const email = `${PREFIX}-expired@example.com`
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(PASSWORD, 10),
          name: '期限切れ',
          role: 'OPERATOR',
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
          passwordChangedAt: new Date(Date.now() - 91 * 86_400_000),
        },
      })
      const loggedIn = await login(email)
      expect(loggedIn.status).toBe(200)
      expect(loggedIn.body.data.user.mustChangePassword).toBe(true)
      const token = loggedIn.body.data.tokens.accessToken
      expect((await request(app).get('/api/v1/hotels').set(auth(token))).status).toBe(403)

      const user = await prisma.user.findUniqueOrThrow({ where: { email } })
      const logs = await prisma.auditLog.findMany({ where: { userId: user.id, action: 'PASSWORD_EXPIRED' } })
      expect(logs).toHaveLength(1)

      const changed = await request(app)
        .put('/api/v1/auth/password')
        .set(auth(token))
        .send({ currentPassword: PASSWORD, newPassword: 'Renewed123!' })
      expect(changed.status, JSON.stringify(changed.body)).toBe(200)
      expect(changed.body.data.user.mustChangePassword).toBe(false)
      expect((await request(app).get('/api/v1/hotels').set(auth(token))).status).toBe(401)
      const renewedToken = changed.body.data.tokens.accessToken as string
      expect((await request(app).get('/api/v1/hotels').set(auth(renewedToken))).status).toBe(200)
      const after = await prisma.user.findUniqueOrThrow({ where: { email } })
      expect(Date.now() - after.passwordChangedAt.getTime()).toBeLessThan(60_000)
    })

    it('期限切れ判定の遅れた書き込みが、直前のパスワード変更を変更待ちに戻さない', async () => {
      const email = `${PREFIX}-expiry-race@example.com`
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(PASSWORD, 10),
          name: '期限判定競合',
          role: 'OPERATOR',
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
          passwordChangedAt: new Date(Date.now() - 91 * 86_400_000),
        },
      })
      const stale = await prisma.user.findUniqueOrThrow({ where: { email } })
      // 古い読み込みが flagExpiredPassword へ入る前に、本人のパスワード変更が確定した状態を再現する
      await prisma.user.update({ where: { id: stale.id }, data: { mustChangePassword: false, passwordChangedAt: new Date() } })

      const { flagExpiredPassword } = await import('../services/authService.js')
      await expect(flagExpiredPassword(stale)).resolves.toBe(false)
      const after = await prisma.user.findUniqueOrThrow({ where: { email } })
      expect(after.mustChangePassword).toBe(false)
      expect(await prisma.auditLog.count({ where: { userId: stale.id, action: 'PASSWORD_EXPIRED' } })).toBe(0)
    })

    it('期限切れ判定の遅れた読み込みでも、先に済んだ一時パスワード発行の変更待ちを尊重する', async () => {
      const email = `${PREFIX}-expiry-reset-race@example.com`
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(PASSWORD, 10),
          name: '期限判定と再発行',
          role: 'OPERATOR',
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
          passwordChangedAt: new Date(Date.now() - 91 * 86_400_000),
        },
      })
      const stale = await prisma.user.findUniqueOrThrow({ where: { email } })
      // 古い読み込みが flagExpiredPassword へ入る前に、管理者の一時パスワード発行が確定した状態を再現する
      await prisma.user.update({ where: { id: stale.id }, data: { mustChangePassword: true, passwordChangedAt: new Date() } })

      const { flagExpiredPassword } = await import('../services/authService.js')
      await expect(flagExpiredPassword(stale)).resolves.toBe(true)
    })

    it('同時の期限切れ判定でも監査ログは1件だけにする', async () => {
      const email = `${PREFIX}-expiry-concurrent@example.com`
      await prisma.user.create({
        data: {
          email,
          password: await bcrypt.hash(PASSWORD, 10),
          name: '期限判定同時',
          role: 'OPERATOR',
          tenantId: TENANT_A,
          hotelId: HOTEL_A,
          passwordChangedAt: new Date(Date.now() - 91 * 86_400_000),
        },
      })
      const stale = await prisma.user.findUniqueOrThrow({ where: { email } })
      const { flagExpiredPassword } = await import('../services/authService.js')
      await expect(Promise.all([flagExpiredPassword(stale), flagExpiredPassword(stale)])).resolves.toEqual([true, true])
      expect(await prisma.auditLog.count({ where: { userId: stale.id, action: 'PASSWORD_EXPIRED' } })).toBe(1)
    })

    it('ログインしたまま期限を過ぎても、次のリクエストから変更を求める', async () => {
      const user = await prisma.user.findUniqueOrThrow({ where: { email: EMAILS.manager } })
      try {
        await prisma.user.update({
          where: { id: user.id },
          data: { passwordChangedAt: new Date(Date.now() - 90 * 86_400_000 - 1000) },
        })
        const res = await request(app).get('/api/v1/hotels').set(auth(tokens.manager))
        expect(res.status).toBe(403)
        expect(res.body.error).toContain('パスワードの変更が必要です')
        const me = await request(app).get('/api/v1/auth/me').set(auth(tokens.manager))
        expect(me.body.data.mustChangePassword).toBe(true)
      } finally {
        await prisma.user.update({
          where: { id: user.id },
          data: { passwordChangedAt: user.passwordChangedAt, mustChangePassword: false },
        })
      }
    })
  })

  describe('招待（パスワードを省略したユーザー登録）', () => {
    it('一時パスワードを本人にメールで送り、初回ログインで変更を求める', async () => {
      const email = `${PREFIX}-invited@example.com`
      const res = await request(app)
        .post('/api/v1/auth/register')
        .set(auth(tokens.manager))
        .send({ email, name: '招待者', role: 'OPERATOR', hotelId: HOTEL_A })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(res.body.data.invitation).toEqual({ emailSent: true, temporaryPassword: null })
      expect(res.body.data.mustChangePassword).toBe(true)

      const mail = [...mailbox.sent].reverse().find((m) => m.to === email)
      expect(mail?.subject).toContain('アカウントのご案内')
      const temporary = mail!.text.match(/一時パスワード: (\S+)/)![1]
      const loggedIn = await login(email, temporary)
      expect(loggedIn.status).toBe(200)
      expect(loggedIn.body.data.user.mustChangePassword).toBe(true)
    })

    it('パスワードを指定した登録は従来どおりで、メールは送らない', async () => {
      const email = `${PREFIX}-direct@example.com`
      const before = mailbox.sent.length
      const res = await request(app)
        .post('/api/v1/auth/register')
        .set(auth(tokens.manager))
        .send({ email, password: PASSWORD, name: '直接登録', role: 'OPERATOR', hotelId: HOTEL_A })
      expect(res.status, JSON.stringify(res.body)).toBe(201)
      expect(res.body.data.invitation).toBeNull()
      expect(res.body.data.mustChangePassword).toBe(false)
      expect(mailbox.sent.length).toBe(before)
    })
  })

  describe('監査ログの保持期間（#49-5）', () => {
    it('保持日数より古い行だけを削除する', async () => {
      const { purgeOldAuditLogsService } = await import('../services/auditService.js')
      const old = await prisma.auditLog.create({
        data: { tenantId: TENANT_A, action: 'UPDATE', entity: 'Test', createdAt: new Date(Date.now() - 400 * 86_400_000) },
      })
      const recent = await prisma.auditLog.create({ data: { tenantId: TENANT_A, action: 'UPDATE', entity: 'Test' } })
      const { deleted } = await purgeOldAuditLogsService(365)
      expect(deleted).toBeGreaterThanOrEqual(1)
      expect(await prisma.auditLog.findUnique({ where: { id: old.id } })).toBeNull()
      expect(await prisma.auditLog.findUnique({ where: { id: recent.id } })).not.toBeNull()
      await prisma.auditLog.delete({ where: { id: recent.id } })
    })
  })

  describe('監査ログの閲覧', () => {
    it('管理者は自テナントのログを新しい順に見られ、パスワードそのものは記録されていない', async () => {
      const res = await request(app).get('/api/v1/audit-logs').query({ hotelId: HOTEL_A }).set(auth(tokens.admin))
      expect(res.status, JSON.stringify(res.body)).toBe(200)
      const actions = res.body.data.items.map((i: { action: string }) => i.action)
      expect(actions).toContain('PASSWORD_RESET')
      expect(actions).toContain('PASSWORD_CHANGED')
      expect(JSON.stringify(res.body)).not.toContain('Operator99!')
      const times = res.body.data.items.map((i: { createdAt: string }) => i.createdAt)
      expect([...times].sort().reverse()).toEqual(times)
    })

    it('操作の種類で絞り込め、カーソルで次のページを取れる', async () => {
      const first = await request(app)
        .get('/api/v1/audit-logs')
        .query({ hotelId: HOTEL_A, action: 'LOGIN', limit: 2 })
        .set(auth(tokens.admin))
      expect(first.body.data.items).toHaveLength(2)
      expect(first.body.data.items.every((i: { action: string }) => i.action === 'LOGIN')).toBe(true)
      expect(first.body.data.nextCursor).toBeTruthy()

      const second = await request(app)
        .get('/api/v1/audit-logs')
        .query({ hotelId: HOTEL_A, action: 'LOGIN', limit: 2, cursor: first.body.data.nextCursor })
        .set(auth(tokens.admin))
      const firstIds = first.body.data.items.map((i: { id: string }) => i.id)
      expect(second.body.data.items.some((i: { id: string }) => firstIds.includes(i.id))).toBe(false)
    })

    it('存在しない日付の範囲指定は400にする', async () => {
      const res = await request(app)
        .get('/api/v1/audit-logs')
        .query({ hotelId: HOTEL_A, from: '2026-02-30' })
        .set(auth(tokens.admin))
      expect(res.status).toBe(400)
    })

    it('運営はテナントに属さない記録と、ホテルの無いテナントの記録を見られ、閲覧も記録される（R-3-10）', async () => {
      await prisma.tenant.create({ data: { id: TENANT_NO_HOTEL, code: TENANT_NO_HOTEL, name: TENANT_NO_HOTEL } })
      const tenantless = await prisma.auditLog.create({
        data: { tenantId: null, userId: ids.platform, action: 'PLATFORM_TEST', entity: 'Platform', entityId: 'tenantless' },
      })
      const inTenant = await prisma.auditLog.create({
        data: { tenantId: TENANT_NO_HOTEL, action: 'PLATFORM_TEST', entity: 'User', entityId: 'hotelless' },
      })

      const platformOnly = await request(app)
        .get('/api/v1/platform/audit-logs')
        .query({ action: 'PLATFORM_TEST' })
        .set(auth(tokens.platform))
      expect(platformOnly.status, JSON.stringify(platformOnly.body)).toBe(200)
      expect(platformOnly.body.data.items.map((i: { id: string }) => i.id)).toEqual([tenantless.id])
      expect(platformOnly.body.data.items[0].tenantId).toBeNull()

      const hotelless = await request(app)
        .get('/api/v1/platform/audit-logs')
        .query({ tenantId: TENANT_NO_HOTEL, action: 'PLATFORM_TEST' })
        .set(auth(tokens.platform))
      expect(hotelless.status, JSON.stringify(hotelless.body)).toBe(200)
      expect(hotelless.body.data.items.map((i: { id: string }) => i.id)).toEqual([inTenant.id])

      // 監査ログそのものを開いたことも、ホテルに紐づかない顧客データの閲覧として残す。
      // 画面の再取得で埋め尽くさないよう、同じ運営・テナント・領域は1時間に1回だけ
      const tenantView = await prisma.auditLog.findFirst({
        where: { tenantId: TENANT_NO_HOTEL, userId: ids.platform, action: 'VIEW', entity: 'PlatformAccess' },
      })
      expect(tenantView?.entityId).toBe(TENANT_NO_HOTEL)
      expect(tenantView?.newValue).toMatchObject({ area: 'platform', method: 'GET', path: '/api/v1/platform/audit-logs', scope: 'audit-logs' })
      const tenantlessView = await prisma.auditLog.findFirst({
        where: { tenantId: null, userId: ids.platform, action: 'VIEW', entity: 'PlatformAccess' },
      })
      expect(tenantlessView?.newValue).toMatchObject({ scope: 'audit-logs' })
      const repeat = await request(app)
        .get('/api/v1/platform/audit-logs')
        .query({ tenantId: TENANT_NO_HOTEL, action: 'PLATFORM_TEST' })
        .set(auth(tokens.platform))
      expect(repeat.status).toBe(200)
      expect(
        await prisma.auditLog.count({ where: { tenantId: TENANT_NO_HOTEL, userId: ids.platform, action: 'VIEW', entity: 'PlatformAccess' } })
      ).toBe(1)

      expect((await request(app).get('/api/v1/platform/audit-logs').query({ tenantId: `${PREFIX}-missing` }).set(auth(tokens.platform))).status).toBe(404)
      expect((await request(app).get('/api/v1/platform/audit-logs').set(auth(tokens.admin))).status).toBe(403)
    })

    it('運営向け監査ログでも利用計測は既定では出さず、明示指定では見られる', async () => {
      const usage = await prisma.auditLog.create({
        data: { tenantId: TENANT_A, action: 'USAGE', entity: 'Test', entityId: `${PREFIX}-usage` },
      })
      const normal = await prisma.auditLog.create({
        data: { tenantId: TENANT_A, action: 'UPDATE', entity: 'Test', entityId: `${PREFIX}-normal` },
      })

      const plain = await request(app)
        .get('/api/v1/platform/audit-logs')
        .query({ tenantId: TENANT_A, limit: 100 })
        .set(auth(tokens.platform))
      expect(plain.status, JSON.stringify(plain.body)).toBe(200)
      const plainIds = plain.body.data.items.map((i: { id: string }) => i.id)
      expect(plainIds).toContain(normal.id)
      expect(plainIds).not.toContain(usage.id)

      const explicit = await request(app)
        .get('/api/v1/platform/audit-logs')
        .query({ tenantId: TENANT_A, action: 'USAGE', limit: 100 })
        .set(auth(tokens.platform))
      expect(explicit.status, JSON.stringify(explicit.body)).toBe(200)
      expect(explicit.body.data.items.map((i: { id: string }) => i.id)).toContain(usage.id)
    })

    it('マネージャーは見られず、他テナントの管理者は 403', async () => {
      expect((await request(app).get('/api/v1/audit-logs').query({ hotelId: HOTEL_A }).set(auth(tokens.manager))).status).toBe(403)
      expect((await request(app).get('/api/v1/audit-logs').query({ hotelId: HOTEL_A }).set(auth(tokens.otherAdmin))).status).toBe(403)
    })
  })
  it('施設限定の手渡し再発行は運営のみ。メール送信なし、監査に値を残さない', async () => {
    const email = PREFIX + '-manual@example.com'
    const { id } = await prisma.user.create({ data: {
      email, name: '手渡し', role: 'ADMIN', tenantId: TENANT_A, hotelId: HOTEL_A,
      password: await bcrypt.hash(PASSWORD, 4),
    } })
    const before = mailbox.sent.length
    const issue = (token: string, hotelId: string) =>
      request(app).post(`/api/v1/users/${id}/reset-password-manual`).set(auth(token)).send({ hotelId })
    expect((await issue(tokens.admin, HOTEL_A)).status).toBe(403)
    expect((await issue(tokens.platform, HOTEL_B)).status).toBe(404)
    const reply = await issue(tokens.platform, HOTEL_A)
    expect(reply.status).toBe(200)
    expect(reply.body.data.emailSent).toBe(false)
    expect(mailbox.sent.length).toBe(before)
    const temp = reply.body.data.temporaryPassword
    expect(temp).toHaveLength(12)
    const log = await prisma.auditLog.findFirstOrThrow({where:{entityId:id,action:'PASSWORD_RESET'}})
    expect(log.newValue).toMatchObject({delivery:'manual',emailSent:false})
    expect(JSON.stringify(log).includes(temp)).toBe(false)
    expect((await login(email, PASSWORD)).status).toBe(401)
    expect((await login(email, temp)).body.data.user.mustChangePassword).toBe(true)
  })

})
