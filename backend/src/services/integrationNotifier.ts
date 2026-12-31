import { APP_NAME } from '../lib/brand.js'
import { config } from '../lib/config.js'
import { mailer, type Mailer } from '../lib/mailer.js'
import { logger } from '../utils/logger.js'

// 連携の異常の通知（#141・#144）。運用担当・サポートにメールと Webhook で知らせる。
// 宛先は環境変数（INTEGRATION_ALERT_EMAILS・INTEGRATION_ALERT_WEBHOOK_URL）。どちらも未設定なら何もしない
// （ホテルの利用者には、ダッシュボードのアラートで知らせる — integrationRunService）。
// 通知の失敗で受信・監視の処理は止めない（ログに残すだけ）。

export interface IntegrationNotice {
  hotelName: string
  tenantName: string
  title: string
  message: string
}

export interface NotifierDeps {
  mailer?: Mailer
  emails?: string[]
  webhookUrl?: string
  fetchImpl?: typeof fetch
}

export function buildIntegrationNoticeText(notice: IntegrationNotice): { subject: string; text: string } {
  const subject = `【${APP_NAME}】${notice.title}（${notice.hotelName}）`
  const text = [
    `会社: ${notice.tenantName}`,
    `ホテル: ${notice.hotelName}`,
    '',
    notice.message,
    '',
    '設定タブの「受信の記録」で、最後に届いた日時と、PC からの報告を確認してください。',
  ].join('\n')
  return { subject, text }
}

export interface OpsNoticeResult {
  mailed: number
  webhook: boolean
  /** 宛先はあるのに、1件も届けられなかった（送り直しの対象）。宛先が未設定のときは false */
  undelivered: boolean
}

/** 通知を送る。送った先の数を返す */
export async function notifyIntegrationIssue(
  notice: IntegrationNotice,
  deps: NotifierDeps = {}
): Promise<OpsNoticeResult> {
  return sendOpsNotice(buildIntegrationNoticeText(notice), deps)
}

/**
 * 運用担当への通知（メールと Webhook）。連携の異常と、不正ログインの疑い（loginFailureWatch）が使う。
 * 宛先は連携の通知と同じ（INTEGRATION_ALERT_EMAILS・INTEGRATION_ALERT_WEBHOOK_URL）。送信の失敗では投げない
 */
export async function sendOpsNotice(
  notice: { subject: string; text: string },
  deps: NotifierDeps = {}
): Promise<OpsNoticeResult> {
  const m = deps.mailer ?? mailer
  const emails = deps.emails ?? config.INTEGRATION_ALERT_EMAILS
  const webhookUrl = deps.webhookUrl ?? config.INTEGRATION_ALERT_WEBHOOK_URL
  const doFetch = deps.fetchImpl ?? fetch
  const { subject, text } = notice

  let mailed = 0
  if (m.enabled) {
    for (const to of emails) {
      try {
        await m.send({ to, subject, text })
        mailed += 1
      } catch (error) {
        // SMTPエラーの本文に宛先・認証情報を含めない。
        const code = (error as { responseCode?: unknown } | null)?.responseCode
        logger.warn({ smtpStatus: typeof code === 'number' ? code : undefined }, '運用担当への通知メールを送れませんでした')
      }
    }
  }

  let webhook = false
  if (webhookUrl) {
    try {
      const res = await doFetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: `${subject}\n${text}` }),
        signal: AbortSignal.timeout(5000),
      })
      webhook = res.ok
      if (!res.ok) logger.warn({ status: res.status }, '運用担当への通知 Webhook が失敗しました')
    } catch (error) {
      logger.warn({ err: error }, '運用担当への通知 Webhook を送れませんでした')
    }
  }

  const attempted = (m.enabled && emails.length > 0) || Boolean(webhookUrl)
  return { mailed, webhook, undelivered: attempted && mailed === 0 && !webhook }
}
