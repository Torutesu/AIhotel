import { afterEach, expect, it, vi } from 'vitest'

afterEach(() => {
  vi.unstubAllEnvs()
  vi.resetModules()
})

it.each([
  ['dgap-smtp', true, false],
  ['smtp', true, true],
  ['none', false, false],
] as const)('MAIL_DRIVER=%s の送信範囲を分離する', async (driver, dgap, other) => {
  vi.stubEnv('ACCOUNT_MAIL_ENABLED', 'false')
  vi.stubEnv('MAIL_DRIVER', driver)
  vi.stubEnv('SMTP_HOST', 'smtp.example.test')
  vi.stubEnv('MAIL_FROM', 'test@example.test')
  const { mailer, dgapMailer, accountMailer } = await import('./mailer.js')
  expect(accountMailer.enabled).toBe(other)
  expect(mailer.enabled).toBe(other)
  expect(dgapMailer.enabled).toBe(dgap)
})

it('招待と再発行だけをDGAPに追加し、一般通知は有効にしない', async () => {
  vi.stubEnv('MAIL_DRIVER', 'dgap-smtp')
  vi.stubEnv('ACCOUNT_MAIL_ENABLED', 'true')
  vi.stubEnv('SMTP_HOST', 'smtp.example.test')
  vi.stubEnv('MAIL_FROM', 'test@example.test')
  const { mailer, dgapMailer, accountMailer } = await import('./mailer.js')
  expect(mailer.enabled).toBe(false)
  expect(accountMailer).toBe(dgapMailer)
  expect(accountMailer.enabled).toBe(true)
  const send = vi.spyOn(accountMailer, 'send').mockResolvedValue(undefined)
  const { sendTemporaryPasswordMail } = await import('../services/accountMailService.js')
  for (const kind of ['invite', 'reset'] as const) {
    expect(await sendTemporaryPasswordMail({
      kind, to: 'person@example.test', name: 'テスト', temporaryPassword: 'test-only',
    })).toBe(true)
  }
  expect(send).toHaveBeenCalledTimes(2)
})

function resendEnv() {
  vi.stubEnv('MAIL_DRIVER', 'dgap-smtp')
  vi.stubEnv('SMTP_HOST', 'smtp.example.test')
  vi.stubEnv('MAIL_FROM', 'dgap@example.test')
  vi.stubEnv('ACCOUNT_MAIL_PROVIDER', 'resend')
  vi.stubEnv('ACCOUNT_MAIL_ENABLED', 'true')
  vi.stubEnv('ACCOUNT_MAIL_FROM', 'info@example.test')
  vi.stubEnv('ACCOUNT_RESEND_API_KEY', 'unit-test-only')
}

afterEach(() => vi.unstubAllGlobals())

it('Resend は招待と再発行だけに使い、単一の宛先と送信元を固定する', async () => {
  resendEnv()
  const post = vi.fn(async () => Response.json({ id: 'receipt' }))
  vi.stubGlobal('fetch', post)
  const { mailer, dgapMailer, accountMailer } = await import('./mailer.js')
  expect(accountMailer).not.toBe(dgapMailer)
  expect(dgapMailer.enabled).toBe(true)
  expect(mailer.enabled).toBe(false)
  const { sendTemporaryPasswordMail } = await import('../services/accountMailService.js')
  for (const kind of ['invite', 'reset'] as const) {
    expect(await sendTemporaryPasswordMail({ kind, to: 'qa@example.test', name: 'QA', temporaryPassword: 'dummy' })).toBe(true)
  }
  expect(post).toHaveBeenCalledTimes(2)
  expect(post).toHaveBeenCalledWith('https://api.resend.com/emails', expect.objectContaining({
    redirect: 'error', method: 'POST', signal: expect.any(AbortSignal),
    body: expect.stringContaining('"from":"info@example.test","to":["qa@example.test"]'),
  }))
})

it.each([403, 429, 500, 200])('Resend %i で受理IDがなければ再送もSMTPへの切替もしない', async status => {
  resendEnv()
  const post = vi.fn(async () => Response.json({}, { status }))
  vi.stubGlobal('fetch', post)
  const { dgapMailer, accountMailer } = await import('./mailer.js')
  const smtp = vi.spyOn(dgapMailer, 'send').mockResolvedValue(undefined)
  await expect(accountMailer.send({ to: 'qa@example.test', subject: 'test', text: 'test' })).rejects.toThrow()
  expect(post).toHaveBeenCalledTimes(1)
  expect(smtp).not.toHaveBeenCalled()
})

it('Resendキー未設定時に既存SMTPに切り替えない', async () => {
  resendEnv()
  vi.stubEnv('ACCOUNT_RESEND_API_KEY', undefined)
  await expect(import('./mailer.js')).rejects.toThrow('ACCOUNT_RESEND_API_KEY')
})
