import { describe, it, expect } from 'vitest'
import { MemoryMailer, type Mailer } from '../lib/mailer.js'
import { buildIntegrationNoticeText, notifyIntegrationIssue } from './integrationNotifier.js'

const notice = { hotelName: 'はいむるぶし', tenantName: '株式会社はいむるぶし', title: 'PMS のデータが届いていません', message: '最後に届いたのは…' }

describe('連携の異常の通知（#141・#144）', () => {
  it('件名にホテル名、本文に会社とホテル', () => {
    const { subject, text } = buildIntegrationNoticeText(notice)
    expect(subject).toContain('PMS のデータが届いていません（はいむるぶし）')
    expect(text).toContain('会社: 株式会社はいむるぶし')
    expect(text).toContain('最後に届いたのは…')
  })

  it('宛先ごとにメールを送り、Webhook には text を POST する', async () => {
    const mailer = new MemoryMailer()
    const bodies: string[] = []
    const result = await notifyIntegrationIssue(notice, {
      mailer,
      emails: ['a@example.com', 'b@example.com'],
      webhookUrl: 'https://hooks.example.com/x',
      fetchImpl: (async (_url: string, init?: RequestInit) => {
        bodies.push(String(init?.body))
        return new Response('ok', { status: 200 })
      }) as typeof fetch,
    })
    expect(result).toEqual({ mailed: 2, webhook: true, undelivered: false })
    expect(mailer.sent.map((m) => m.to)).toEqual(['a@example.com', 'b@example.com'])
    expect(JSON.parse(bodies[0]).text).toContain('はいむるぶし')
  })

  it('メールが無効・Webhook 未設定なら何もしない。送信の失敗で投げない', async () => {
    const disabled: Mailer = { enabled: false, send: async () => { throw new Error('呼ばれないこと') } }
    expect(await notifyIntegrationIssue(notice, { mailer: disabled, emails: ['a@example.com'], webhookUrl: undefined })).toEqual({
      mailed: 0,
      webhook: false,
      undelivered: false,
    })

    const failing: Mailer = { enabled: true, send: async () => { throw new Error('SMTP down') } }
    const result = await notifyIntegrationIssue(notice, {
      mailer: failing,
      emails: ['a@example.com'],
      webhookUrl: 'https://hooks.example.com/x',
      fetchImpl: (async () => { throw new Error('network') }) as typeof fetch,
    })
    expect(result).toEqual({ mailed: 0, webhook: false, undelivered: true })
  })
})
