import { describe, it, expect } from 'vitest'
import { buildLoginFailureNoticeText, maskEmail } from './loginFailureWatch.js'

describe('不正ログインの疑いの通知の本文（19-2）', () => {
  it('メールアドレスはローカル部の先頭2文字だけ残す', () => {
    expect(maskEmail('victim@example.com')).toBe('vi***@example.com')
    expect(maskEmail('a@example.com')).toBe('a***@example.com')
    expect(maskEmail('no-at-mark')).toBe('***')
  })

  it('件名に件数、本文に上位のアドレス・接続元。無ければ（なし）', () => {
    const { subject, text } = buildLoginFailureNoticeText({
      total: 12,
      topEmails: [{ email: 'vi***@example.com', count: 12 }],
      topIps: [],
    })
    expect(subject).toContain('直近1時間に12件')
    expect(text).toContain('vi***@example.com: 12件')
    expect(text).toContain('（なし）')
  })
})
