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
