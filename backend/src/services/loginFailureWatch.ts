import { prisma } from '../lib/prisma.js'
import { APP_NAME } from '../lib/brand.js'
import { config } from '../lib/config.js'
import { logger } from '../utils/logger.js'
import { sendOpsNotice, type NotifierDeps } from './integrationNotifier.js'

// 不正ログインの疑いの通知（クラウドチェック 19-2「1時間に10件を超えるログイン失敗で通知」）。
// ログインの失敗（監査ログ LOGIN_FAILED）をサービス全体で直近1時間ぶん数え、しきい値を超えたら運用担当に知らせる。
// 数えるのは DB の監査ログなので、レプリカが複数でも合計で判定する。通知の間引き（1時間に1回）はプロセスのメモリで持つ
// （レプリカごとに1回までは重なりうる）。ホテルの利用者には知らせない（アカウントのロックは別に効いている — #78）。

/** 直近1時間のログイン失敗がこの件数を超えたら通知する */
export const LOGIN_FAILURE_ALERT_THRESHOLD = 10
export const LOGIN_FAILURE_WINDOW_MS = 60 * 60 * 1000

let lastNotifiedAt: number | null = null

/** テスト用: 間引きの記憶を消す */
export function resetLoginFailureWatch(): void {
  lastNotifiedAt = null
}

export interface LoginFailureSummary {
  total: number
  /** 失敗の多いメールアドレス（上位5件。件数つき） */
  topEmails: Array<{ email: string; count: number }>
  /** 失敗の多い接続元（上位5件。件数つき） */
  topIps: Array<{ ip: string; count: number }>
}

export function buildLoginFailureNoticeText(summary: LoginFailureSummary): { subject: string; text: string } {
  const subject = `【${APP_NAME}】ログインの失敗が多くなっています（直近1時間に${summary.total}件）`
  const list = (rows: Array<{ key: string; count: number }>) =>
    rows.length === 0 ? ['  （なし）'] : rows.map((r) => `  ${r.key}: ${r.count}件`)
  const text = [
    `直近1時間のログインの失敗が ${summary.total} 件あり、通知のしきい値（${LOGIN_FAILURE_ALERT_THRESHOLD}件）を超えました。`,
    'パスワードの総当たりなど、不正なログインの試みの可能性があります。',
    '',
    '失敗の多いメールアドレス:',
    ...list(summary.topEmails.map((r) => ({ key: r.email, count: r.count }))),
    '',
    '失敗の多い接続元:',
    ...list(summary.topIps.map((r) => ({ key: r.ip, count: r.count }))),
    '',
    '監査ログ（操作 LOGIN_FAILED）で詳細を確認し、必要なら接続元の遮断（WAF）やテナントの IP 制限を検討してください。',
    'この通知は1時間に1回までです。',
  ].join('\n')
  return { subject, text }
}

/** 通知に載せるメールアドレスは一部を伏せる（宛先が外部のチャットでも、アドレスそのものは出さない） */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@')
  if (at <= 0) return '***'
  const local = email.slice(0, at)
  return `${local.slice(0, Math.min(2, local.length))}***${email.slice(at)}`
}

function topCounts(values: Array<string | null | undefined>, limit = 5): Array<{ key: string; count: number }> {
  const counts = new Map<string, number>()
  for (const v of values) {
    const key = v && v.length > 0 ? v : '（不明）'
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return [...counts.entries()]
    .map(([key, count]) => ({ key, count }))
    .sort((a, b) => b.count - a.count || a.key.localeCompare(b.key))
    .slice(0, limit)
}

/**
 * ログインの失敗を記録した直後に呼ぶ。直近1時間の失敗がしきい値を超えていて、1時間以内に通知していなければ通知する。
 * 通知したら true。失敗しても投げない（ログインの応答を止めない）
 */
export async function checkLoginFailureSpike(now: Date = new Date(), deps: NotifierDeps = {}): Promise<boolean> {
  try {
    if (lastNotifiedAt !== null && now.getTime() - lastNotifiedAt < LOGIN_FAILURE_WINDOW_MS) return false
    const since = new Date(now.getTime() - LOGIN_FAILURE_WINDOW_MS)
    // 上限は付けない（createdAt は DB の時計で入るので、アプリの時計より進んでいると直近の失敗が漏れる）
    const where = { action: 'LOGIN_FAILED', createdAt: { gt: since } }
    const total = await prisma.auditLog.count({ where })
    if (total <= LOGIN_FAILURE_ALERT_THRESHOLD) return false

    // 先に記憶してから送る（同時に届いた失敗で二重に送らない）。
    // DBの件数確認を待っている間に別の確認が記憶していることがあるため、代入までawaitを挟まずにもう一度確かめる
    if (lastNotifiedAt !== null && now.getTime() - lastNotifiedAt < LOGIN_FAILURE_WINDOW_MS) return false
    lastNotifiedAt = now.getTime()
    const rows = await prisma.auditLog.findMany({
      where,
      select: { newValue: true, ipAddress: true },
      orderBy: { createdAt: 'desc' },
      take: 1000,
    })
    const emailOf = (v: unknown): string | null => {
      if (v && typeof v === 'object' && 'email' in v && typeof (v as { email: unknown }).email === 'string') {
        return (v as { email: string }).email
      }
      return null
    }
    const summary: LoginFailureSummary = {
      total,
      topEmails: topCounts(rows.map((r) => { const e = emailOf(r.newValue); return e ? maskEmail(e) : null })).map((r) => ({ email: r.key, count: r.count })),
      topIps: topCounts(rows.map((r) => r.ipAddress)).map((r) => ({ ip: r.key, count: r.count })),
    }
    logger.warn({ total }, 'ログインの失敗が多くなっています。運用担当に通知します')
    const sent = await sendOpsNotice(buildLoginFailureNoticeText(summary), deps)
    // 宛先があるのにどこにも届かなかったら、次の失敗でもう一度送る（1時間黙らない）
    const hasDestination = (deps.emails ?? config.INTEGRATION_ALERT_EMAILS).length > 0 || Boolean(deps.webhookUrl ?? config.INTEGRATION_ALERT_WEBHOOK_URL)
    if (hasDestination && sent.mailed === 0 && !sent.webhook) {
      lastNotifiedAt = null
      return false
    }
    return true
  } catch (error) {
    logger.warn({ err: error }, 'ログインの失敗の監視に失敗しました')
    return false
  }
}
