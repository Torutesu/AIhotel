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
  vi.stubEnv('MAIL_DRIVER', driver)
  vi.stubEnv('SMTP_HOST', 'smtp.example.test')
  vi.stubEnv('MAIL_FROM', 'test@example.test')
  const { mailer, dgapMailer } = await import('./mailer.js')
  expect(mailer.enabled).toBe(other)
  expect(dgapMailer.enabled).toBe(dgap)
})
