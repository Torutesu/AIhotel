import nodemailer, { type Transporter } from 'nodemailer'
import { config } from './config.js'

// メール送信の抽象化層（#89, #21）。
//
// storage.ts と同じ思想で、送り方（SMTP・送信しない・テスト用のメモリ）を config で差し替える。
// 呼び出し側（services/accountMailService.ts）は Mailer インターフェースだけに依存する。
// クラウド固有のメール API（SES・SendGrid 等の SDK）は使わず、どこでも使える SMTP に統一する（#21 の推奨）。

export interface MailMessage {
  to: string
  subject: string
  text: string
}

export interface Mailer {
  /** 送信できる設定かどうか。false なら呼び出し側は画面で伝えるなどの代替手段を取る */
  readonly enabled: boolean
  send(message: MailMessage): Promise<void>
}

/** 送信しない（既定）。send を呼ぶのは呼び出し側の誤りなので投げる */
class DisabledMailer implements Mailer {
  readonly enabled = false
  async send(): Promise<void> {
    throw new Error('メール送信が設定されていません（MAIL_DRIVER=none）')
  }
}

/** 送信内容をプロセス内に貯めるだけ（テスト用。本番では config が拒否する） */
export class MemoryMailer implements Mailer {
  readonly enabled = true
  readonly sent: MailMessage[] = []
  async send(message: MailMessage): Promise<void> {
    this.sent.push(message)
  }
}

type SmtpTransport = Pick<Transporter, 'sendMail'>

/** nodemailer に渡す SMTP 設定（テストから確かめられるよう純関数にする） */
export function smtpTransportOptions(input: {
  host: string
  port: number
  secure: boolean
  user?: string
  pass?: string
}) {
  return {
    connectionTimeout: 4000,
    greetingTimeout: 3000,
    socketTimeout: 8000,
    host: input.host,
    port: input.port,
    secure: input.secure,
    // 587 番では、サーバーが STARTTLS を広告しない（または広告を削られた）接続でも
    // nodemailer は平文のまま送れるため、STARTTLS を必須にする。
    // 一時パスワードを載せるメールを、暗号化できない接続では送らない
    requireTLS: !input.secure,
    ...(input.user ? { auth: { user: input.user, pass: input.pass! } } : {}),
  }
}

export class SmtpMailer implements Mailer {
  readonly enabled = true
  constructor(
    private readonly transport: SmtpTransport,
    private readonly from: string
  ) {}

  async send(message: MailMessage): Promise<void> {
    // Nodemailer 10 cancels the underlying SMTP connection on abort.
    const mail = { from: this.from, to: message.to, subject: message.subject, text: message.text,
      signal: AbortSignal.timeout(9000) }
    await this.transport.sendMail(mail)
  }
}

function createMailer(): Mailer {
  switch (config.MAIL_DRIVER) {
    case 'none':
      return new DisabledMailer()
    case 'memory':
      return new MemoryMailer()
    case 'dgap-smtp':
    case 'smtp': {
      // 必須項目は config の superRefine で検証済み
      const transport = nodemailer.createTransport(
        smtpTransportOptions({
          host: config.SMTP_HOST!,
          port: config.SMTP_PORT,
          secure: config.SMTP_SECURE,
          user: config.SMTP_USER,
          pass: config.SMTP_PASS,
        })
      )
      return new SmtpMailer(transport, config.MAIL_FROM!)
    }
    default: {
      const exhaustiveCheck: never = config.MAIL_DRIVER
      throw new Error(`未対応の MAIL_DRIVER です: ${exhaustiveCheck}`)
    }
  }
}

export const dgapMailer: Mailer = createMailer()
export const mailer: Mailer = config.MAIL_DRIVER === 'dgap-smtp' ? new DisabledMailer() : dgapMailer

// 送信先は固定。本文・認証情報・プロバイダーのエラー本文はログに残さない。
class ResendAccountMailer implements Mailer {
  readonly enabled = true

  async send(message: MailMessage): Promise<void> {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(9000),
      headers: {
        Authorization: `Bearer ${config.ACCOUNT_RESEND_API_KEY}`,
        'Content-Type': 'application/json',
        'User-Agent': 'Revest/1.0',
      },
      body: JSON.stringify({
        from: config.ACCOUNT_MAIL_FROM,
        to: [message.to],
        subject: message.subject,
        text: message.text,
      }),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw Object.assign(new Error('Resend rejected email'), { code: 'RESEND_' + response.status })
    }
    const receipt = await response.json() as { id?: unknown } | null
    if (typeof receipt?.id !== 'string' || !receipt.id.trim()) throw new Error('Missing Resend receipt')
  }
}

function createAccountMailer(): Mailer {
  if (config.ACCOUNT_MAIL_PROVIDER === 'resend') {
    return config.ACCOUNT_MAIL_ENABLED ? new ResendAccountMailer() : new DisabledMailer()
  }
  return config.MAIL_DRIVER === 'dgap-smtp' && config.ACCOUNT_MAIL_ENABLED ? dgapMailer : mailer
}

export const accountMailer = createAccountMailer()
