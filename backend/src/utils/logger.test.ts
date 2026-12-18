import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { describe, expect, it } from 'vitest'

import { isSensitiveLogKey, sanitizeLogValue } from './logger.js'

const execFileAsync = promisify(execFile)

describe('sanitizeLogValue（S-2）', () => {
  it('パスワード・トークン・鍵を任意の深さと配列の中でも隠す', () => {
    const sanitized = sanitizeLogValue({
      password: 'plain-password',
      body: {
        currentPassword: 'current-password',
        nested: { newPassword: 'new-password' },
      },
      rows: [{ refreshToken: 'refresh-token' }, { accessToken: 'access-token' }],
      response: { temporaryPassword: 'temporary-password', otpauthUri: 'otpauth-secret' },
      integrationKey: 'integration-key',
      clientSecret: 'client-secret',
    }) as {
      password: string
      body: { currentPassword: string }
      rows: Array<{ refreshToken: string }>
    }

    const serialized = JSON.stringify(sanitized)
    for (const secret of [
      'plain-password',
      'current-password',
      'new-password',
      'refresh-token',
      'access-token',
      'temporary-password',
      'otpauth-secret',
      'integration-key',
      'client-secret',
    ]) {
      expect(serialized).not.toContain(secret)
    }
    expect(sanitized.password).toBe('[REDACTED]')
    expect(sanitized.body.currentPassword).toBe('[REDACTED]')
    expect(sanitized.rows[0].refreshToken).toBe('[REDACTED]')
  })

  it('秘密ではない状態の項目は残し、Error はシリアライザへそのまま渡す', () => {
    const error = new Error('db failed')
    const sanitized = sanitizeLogValue({
      passwordChangedAt: '2026-01-01T00:00:00Z',
      passwordExpiresOn: '2026-02-01',
      integrationKeyId: 'key-id',
      err: error,
    }) as Record<string, unknown>

    expect(sanitized).toMatchObject({
      passwordChangedAt: '2026-01-01T00:00:00Z',
      passwordExpiresOn: '2026-02-01',
      integrationKeyId: 'key-id',
    })
    expect(sanitized.err).toBe(error)
  })

  it('項目名を camelCase と区切り文字の両方で判定する', () => {
    for (const key of ['newPassword', 'refresh_token', 'mfaSecret', 'apiKey', 'set-cookie']) {
      expect(isSensitiveLogKey(key)).toBe(true)
    }
    for (const key of ['passwordExpiresOn', 'integrationKeyId', 'rowCount']) {
      expect(isSensitiveLogKey(key)).toBe(false)
    }
  })

  it('循環参照でも止まらない', () => {
    const value: Record<string, unknown> = { password: 'secret' }
    value.self = value
    const sanitized = sanitizeLogValue(value) as Record<string, unknown>
    expect(sanitized.password).toBe('[REDACTED]')
    expect(sanitized.self).toBe('[Circular]')
  })

  it('logger の出力にも平文を残さない', async () => {
    const script = "import { logger } from './src/utils/logger.js'; logger.info({ input: { nested: { newPassword: 'logger-secret' } } }, 'redaction test')"
    const { stdout } = await execFileAsync(process.execPath, ['--import', 'tsx', '--eval', script], {
      cwd: process.cwd(),
      env: { ...process.env, LOG_LEVEL: 'info' },
    })

    expect(stdout).not.toContain('logger-secret')
    expect(stdout).toContain('[REDACTED]')
  })

  it('child の固定項目と出力にも平文を残さない', async () => {
    const script = "import { logger } from './src/utils/logger.js'; logger.child({ credentials: { serviceSecret: 'binding-secret' } }).info({ input: { childToken: 'child-secret' } }, 'child redaction test')"
    const { stdout } = await execFileAsync(process.execPath, ['--import', 'tsx', '--eval', script], {
      cwd: process.cwd(),
      env: { ...process.env, LOG_LEVEL: 'info' },
    })

    expect(stdout).not.toContain('binding-secret')
    expect(stdout).not.toContain('child-secret')
    expect(stdout).toContain('[REDACTED]')
  })
})
