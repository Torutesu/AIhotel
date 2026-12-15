import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest'
import { PrismaClient } from '@prisma/client'
import { MemoryMailer } from '../lib/mailer.js'

// 不正ログインの疑いの通知（クラウドチェック 19-2）の統合テスト。
// 直近1時間のログイン失敗（監査ログ LOGIN_FAILED）が10件を超えたら運用担当に通知し、1時間は繰り返さない。
// ほかのテストの失敗と混ざらないよう、遠い未来の時刻に監査ログを作って数える。
//
// DATABASE_URL が無ければスキップする。データは entity = lfwtest で作って消す。

const hasDatabase = Boolean(process.env.DATABASE_URL)
const describeIntegration = hasDatabase ? describe : describe.skip

const ENTITY = 'lfwtest'
const BASE = new Date('2099-03-01T10:00:00Z')

describeIntegration('不正ログインの疑いの通知（19-2）', () => {
  let prisma: PrismaClient
  let watch: typeof import('../services/loginFailureWatch.js')

  async function cleanup() {
    await prisma.auditLog.deleteMany({ where: { entity: ENTITY } })
  }

  async function addFailures(count: number, at: Date, email = 'victim@example.com', ip = '203.0.113.5') {
    await prisma.auditLog.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        action: 'LOGIN_FAILED',
        entity: ENTITY,
        newValue: { email, reason: 'BAD_PASSWORD' },
        ipAddress: ip,
        createdAt: new Date(at.getTime() - i * 1000),
      })),
    })
  }

  beforeAll(async () => {
    prisma = new PrismaClient()
    watch = await import('../services/loginFailureWatch.js')
    await cleanup()
  })

  beforeEach(async () => {
    await cleanup()
    watch.resetLoginFailureWatch()
  })

  afterAll(async () => {
    await cleanup()
    await prisma.$disconnect()
  })

  it('10件までは通知しない。11件目で通知し、宛先と本文に件数・伏せたアドレス・接続元が載る', async () => {
    const mailer = new MemoryMailer()
    const deps = { mailer, emails: ['ops@example.com'], webhookUrl: undefined }

    await addFailures(10, BASE)
    expect(await watch.checkLoginFailureSpike(BASE, deps)).toBe(false)
    expect(mailer.sent).toHaveLength(0)

    await addFailures(1, BASE, 'other@example.com', '198.51.100.7')
    expect(await watch.checkLoginFailureSpike(BASE, deps)).toBe(true)
    expect(mailer.sent).toHaveLength(1)
    const [mail] = mailer.sent
    expect(mail.to).toBe('ops@example.com')
    expect(mail.subject).toContain('直近1時間に11件')
    expect(mail.text).toContain('vi***@example.com: 10件')
    expect(mail.text).not.toContain('victim@example.com')
    expect(mail.text).toContain('203.0.113.5: 10件')
    expect(mail.text).toContain('198.51.100.7: 1件')
  })

  it('通知したら1時間は繰り返さない。1時間たって、まだ多ければもう一度', async () => {
    const mailer = new MemoryMailer()
    const deps = { mailer, emails: ['ops@example.com'], webhookUrl: undefined }

    await addFailures(11, BASE)
    expect(await watch.checkLoginFailureSpike(BASE, deps)).toBe(true)

    const later = new Date(BASE.getTime() + 30 * 60 * 1000)
    await addFailures(5, later)
    expect(await watch.checkLoginFailureSpike(later, deps)).toBe(false)

    const nextHour = new Date(BASE.getTime() + 61 * 60 * 1000)
    await addFailures(11, nextHour)
    expect(await watch.checkLoginFailureSpike(nextHour, deps)).toBe(true)
    expect(mailer.sent).toHaveLength(2)
  })

  it('宛先があるのにどこにも届かなかったら、次の失敗でもう一度送る', async () => {
    await addFailures(11, BASE)
    const failing = { enabled: true, send: async () => { throw new Error('SMTP down') } }
    expect(await watch.checkLoginFailureSpike(BASE, { mailer: failing, emails: ['ops@example.com'], webhookUrl: undefined })).toBe(false)
    const mailer = new MemoryMailer()
    expect(await watch.checkLoginFailureSpike(BASE, { mailer, emails: ['ops@example.com'], webhookUrl: undefined })).toBe(true)
    expect(mailer.sent).toHaveLength(1)
  })

  it('1時間より前の失敗は数えない', async () => {
    const mailer = new MemoryMailer()
    await addFailures(8, new Date(BASE.getTime() - 2 * 60 * 60 * 1000))
    await addFailures(5, BASE)
    expect(await watch.checkLoginFailureSpike(BASE, { mailer, emails: ['ops@example.com'], webhookUrl: undefined })).toBe(false)
    expect(mailer.sent).toHaveLength(0)
  })

  it('同時に届いた失敗の確認が重なっても通知は1通だけにする', async () => {
    const mailer = new MemoryMailer()
    const deps = { mailer, emails: ['ops@example.com'], webhookUrl: undefined }
    await addFailures(11, BASE)

    const results = await Promise.all([
      watch.checkLoginFailureSpike(BASE, deps),
      watch.checkLoginFailureSpike(BASE, deps),
    ])

    expect(results.filter(Boolean)).toHaveLength(1)
    expect(mailer.sent).toHaveLength(1)
  })
})
