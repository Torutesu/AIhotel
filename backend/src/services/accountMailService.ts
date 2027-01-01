import { APP_NAME, APP_NAME_EN } from '../lib/brand.js'
import { config } from '../lib/config.js'
import { accountMailer, type Mailer } from '../lib/mailer.js'
import { logger } from '../utils/logger.js'

// アカウント運用のメール（#89）。招待（新規ユーザーの一時パスワード）と、管理者による一時パスワードの再発行。
//
// 一時パスワードは次回ログイン時に変更を強制される（User.mustChangePassword）ので、
// メールに載るのは「最初の1回だけ使える」値。リンク方式のリセット（公開エンドポイント）は作らない —
// AGENTS.md が公開を認めているのは /auth/login・/auth/refresh・ヘルスチェックだけのため。

export type TemporaryPasswordMailKind = 'invite' | 'reset'

export interface TemporaryPasswordMail {
  kind: TemporaryPasswordMailKind
  to: string
  name: string
  temporaryPassword: string
}

export function buildTemporaryPasswordMail(
  mail: TemporaryPasswordMail,
  loginUrl: string
): { subject: string; text: string } {
  const intro =
    mail.kind === 'invite'
      ? `${APP_NAME}（${APP_NAME_EN}）のアカウントが作成されました。`
      : '管理者があなたのアカウントの一時パスワードを発行しました。以前のパスワードと、ログイン中の端末のセッションは無効になっています。'
  const subject =
    mail.kind === 'invite'
      ? `【${APP_NAME}】アカウントのご案内`
      : `【${APP_NAME}】一時パスワードのお知らせ`
  const text = [
    `${mail.name} 様`,
    '',
    intro,
    '',
    `ログイン画面: ${loginUrl}`,
    `メールアドレス: ${mail.to}`,
    `一時パスワード: ${mail.temporaryPassword}`,
    '',
    'ログインすると新しいパスワードの設定を求められます。',
    'お心当たりのない場合は、このメールを破棄し、所属先の管理者にお知らせください。',
  ].join('\n')
  return { subject, text }
}

/**
 * 一時パスワードをメールで本人に送る。送れたら true。
 * 失敗時は false。再発行元はパスワード変更を取り消す。
 */
export async function sendTemporaryPasswordMail(
  mail: TemporaryPasswordMail,
  deps: { mailer?: Mailer; loginUrl?: string } = {}
): Promise<boolean> {
  const m = deps.mailer ?? accountMailer
  if (!m.enabled) return false
  const { subject, text } = buildTemporaryPasswordMail(mail, deps.loginUrl ?? config.appPublicUrl)
  try {
    await m.send({ to: mail.to, subject, text })
    return true
  } catch (err) {
    const code = (err as {code?: unknown} | null)?.code
    // 本文（一時パスワード）はログに出さない
    logger.warn(
      { kind: mail.kind, code: typeof code === 'string' && /^(ETIMEDOUT|EAUTH|ECONNECTION|EENVELOPE|EMESSAGE|ABORT_ERR|EDNS|RESEND_[45]\d{2})$/.test(code) ? code : 'OTHER' },
      '一時パスワードのメール送信に失敗しました'
    )
    return false
  }
}
