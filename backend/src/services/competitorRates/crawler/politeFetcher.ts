import { ALLOW_ALL, DISALLOW_ALL, isAllowed, parseRobotsTxt, type RobotsRules } from './robots.js'
import { decodeHtml, detectBlock, SiteBlockedError } from './pageSignals.js'
import { assertPublicCrawlUrl, BlockedCrawlAddressError, crawlFetch } from './egress.js'

// 競合サイトを巡回するときの HTTP（D-13 — 自前巡回の基盤）。types.ts の約束（robots.txt の尊重・数秒おき）をここで守る。
// - サイトごとに robots.txt を読み（24時間キャッシュ）、禁止されたパスは取りに行かない（RobotsDisallowedError）
// - 同じホストへのリクエストは minIntervalMs（と robots.txt の Crawl-delay の長いほう）以上あける
// - 間隔には jitterRatio の分だけゆらぎを足す（決まった間隔で叩き続けない）
// - 429 / 503 は Retry-After（無ければ間隔の2倍）だけ待って最大 MAX_RETRIES 回やり直す。それ以外の失敗はすぐ例外
// - リダイレクトは最初に取った origin と一致するときだけ辿る（別ホスト・社内ネットワークへ連れて行かれないように）
// - 401 / 403・再試行しても続く 429・CAPTCHA やアクセス制限の画面は「止められた」とみなして SiteBlockedError（すり抜けない）
// - 本文は Content-Type・<meta charset> の文字コードで読む（Shift_JIS のサイトがある）
// - 名乗る User-Agent は config の EXTERNAL_FETCH_USER_AGENT（連絡先を入れる）

export const ROBOTS_TTL_MS = 24 * 60 * 60 * 1000
export const MAX_RETRIES = 2
const MAX_RETRY_AFTER_MS = 60_000
const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/**
 * 取得を始めた origin 以外への遷移を拒否する。
 * 外部サイトのリダイレクトを素通しにすると、社内ネットワークやメタデータサービスへ誘導されても
 * その本文を料金ページとして読んでしまう（SSRF）。ホスト正規化のリダイレクトだけを許すため、origin は完全一致にする
 */
export function assertSameCrawlOrigin(originalUrl: string, nextUrl: string): void {
  const original = new URL(originalUrl)
  const next = new URL(nextUrl)
  if (next.username || next.password || next.origin !== original.origin) {
    throw new Error('リダイレクト先が最初の取得元と違うため追いません')
  }
}

export class RobotsDisallowedError extends Error {
  constructor(url: string) {
    super(`robots.txt で禁止されているため取得しません: ${url}`)
    this.name = 'RobotsDisallowedError'
  }
}

export interface PoliteFetcherOptions {
  userAgent: string
  minIntervalMs: number
  timeoutMs?: number
  /** 間隔のゆらぎ（0.5 なら 1.0〜1.5 倍）。既定 0 */
  jitterRatio?: number
  /** テスト用に差し替える */
  fetchImpl?: typeof fetch
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  random?: () => number
}

export class PoliteFetcher {
  private readonly robots = new Map<string, { rules: RobotsRules; fetchedAt: number }>()
  private readonly lastRequestAt = new Map<string, number>()
  private readonly fetchImpl: typeof fetch
  private readonly sleep: (ms: number) => Promise<void>
  private readonly now: () => number
  private readonly random: () => number

  constructor(private readonly options: PoliteFetcherOptions) {
    this.fetchImpl = options.fetchImpl ?? crawlFetch
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)))
    this.now = options.now ?? Date.now
    this.random = options.random ?? Math.random
  }

  private async rawRequest(url: string, init: RequestInit = {}): Promise<Response> {
    // テストで fetch を差し替えたときも、IP 直指定の社内アドレスには robots.txt すら送らない
    assertPublicCrawlUrl(url)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 30_000)
    try {
      return await this.fetchImpl(url, {
        ...init,
        signal: controller.signal,
        headers: { 'User-Agent': this.options.userAgent, 'Accept-Language': 'ja', ...(init.headers ?? {}) },
      })
    } finally {
      clearTimeout(timer)
    }
  }

  /** robots.txt などの取得。redirect を自動で辿らせず、同じ origin の遷移だけをたどる */
  private async request(url: string, init: RequestInit = {}, originalUrl = url, redirects = 0): Promise<Response> {
    const res = await this.rawRequest(url, { ...init, redirect: 'manual' })
    if (!REDIRECT_STATUSES.has(res.status)) return res
    const location = res.headers.get('location')
    if (!location || redirects >= MAX_REDIRECTS) return res
    const next = new URL(location, url).toString()
    assertSameCrawlOrigin(originalUrl, next)
    await this.waitTurn(new URL(next).origin, null)
    return this.request(next, init, originalUrl, redirects + 1)
  }

  /** robots.txt の規則（キャッシュ）。404 などは「すべて許可」、5xx・通信の失敗は「すべて禁止」 */
  async rulesFor(origin: string): Promise<RobotsRules> {
    const cached = this.robots.get(origin)
    if (cached && this.now() - cached.fetchedAt < ROBOTS_TTL_MS) return cached.rules
    let rules: RobotsRules
    try {
      await this.waitTurn(origin, null)
      const res = await this.request(`${origin}/robots.txt`)
      if (res.ok) rules = parseRobotsTxt(await res.text(), this.options.userAgent)
      // 5xx は RFC 9309 どおりすべて禁止。401 / 403 は「このボットを拒んでいる」とみなしてすべて禁止
      // 3xx を最後まで辿れなかったときも、分からないまま許可にはしない
      else if ((res.status >= 300 && res.status < 400) || res.status >= 500 || res.status === 401 || res.status === 403) rules = DISALLOW_ALL
      else rules = ALLOW_ALL
    } catch (error) {
      // 社内アドレスを明示的に拒否した例外は「取れない」と混ぜず、設定側が分かる形で返す
      if (error instanceof BlockedCrawlAddressError) throw error
      rules = DISALLOW_ALL
    }
    this.robots.set(origin, { rules, fetchedAt: this.now() })
    return rules
  }

  private async waitTurn(origin: string, rules: RobotsRules | null) {
    const base = Math.max(this.options.minIntervalMs, (rules?.crawlDelaySec ?? 0) * 1000)
    const interval = base * (1 + (this.options.jitterRatio ?? 0) * this.random())
    const last = this.lastRequestAt.get(origin)
    if (last != null) {
      const wait = last + interval - this.now()
      if (wait > 0) await this.sleep(wait)
    }
    this.lastRequestAt.set(origin, this.now())
  }

  /** robots.txt を確かめ、間隔をあける（ブラウザで開く前に使う）。禁止なら例外 */
  async permit(url: string): Promise<void> {
    const parsed = new URL(url)
    const rules = await this.rulesFor(parsed.origin)
    if (!isAllowed(rules, `${parsed.pathname}${parsed.search}`)) throw new RobotsDisallowedError(url)
    await this.waitTurn(parsed.origin, rules)
  }

  /** 巡回して本文を返す。禁止・失敗は例外 */
  async getText(url: string, init: RequestInit = {}): Promise<string> {
    return this.getTextFollowingRedirect(url, url, init, 0)
  }

  private async getTextFollowingRedirect(originalUrl: string, url: string, init: RequestInit, redirects: number): Promise<string> {
    const parsed = new URL(url)
    const rules = await this.rulesFor(parsed.origin)
    if (!isAllowed(rules, `${parsed.pathname}${parsed.search}`)) throw new RobotsDisallowedError(url)
    for (let attempt = 0; ; attempt++) {
      await this.waitTurn(parsed.origin, rules)
      // リダイレクトは fetch に自動で辿らせない。別 origin（社内ネットワーク等）へ連れて行かれないかを1回ごとに確かめる
      const res = await this.rawRequest(url, { ...init, redirect: 'manual' })
      if (REDIRECT_STATUSES.has(res.status)) {
        const location = res.headers.get('location')
        if (!location) throw new Error(`リダイレクト先の無い応答でした（HTTP ${res.status}）: ${url}`)
        if (redirects >= MAX_REDIRECTS) throw new Error(`リダイレクトが${MAX_REDIRECTS}回を超えました: ${originalUrl}`)
        const next = new URL(location, url).toString()
        assertSameCrawlOrigin(originalUrl, next)
        return this.getTextFollowingRedirect(originalUrl, next, init, redirects + 1)
      }
      if (res.ok) {
        const html = decodeHtml(await res.arrayBuffer(), res.headers.get('content-type'))
        const blocked = detectBlock(res.status, html)
        if (blocked) throw new SiteBlockedError(url, blocked)
        return html
      }
      const blocked = detectBlock(res.status, null)
      if (blocked) throw new SiteBlockedError(url, blocked)
      if (res.status === 429 && attempt >= MAX_RETRIES) throw new SiteBlockedError(url, 'HTTP 429 が続く')
      if ((res.status === 429 || res.status === 503) && attempt < MAX_RETRIES) {
        const retryAfter = Number(res.headers.get('retry-after'))
        const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : this.options.minIntervalMs * 2
        await this.sleep(Math.min(MAX_RETRY_AFTER_MS, wait))
        continue
      }
      throw new Error(`取得に失敗しました（HTTP ${res.status}）: ${url}`)
    }
  }
}
