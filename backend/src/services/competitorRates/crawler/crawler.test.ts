import { describe, expect, it } from 'vitest'
import { isAllowed, parseRobotsTxt, productToken } from './robots.js'
import { PoliteFetcher, RobotsDisallowedError } from './politeFetcher.js'
import { createScriptedSource, CRAWL_MAX_DAYS_AHEAD, mergeRates, type SiteScript } from './scriptedSource.js'
import { decodeHtml, detectBlock, SiteBlockedError } from './pageSignals.js'

// 競合サイトの自前巡回の基盤（D-13）: robots.txt、間隔・再試行、決まった手順の取得元のひな形

const UA = 'RevSt-RevenueBot/1.0 (+https://example.com/bot)'

describe('robots.txt', () => {
  const text = `
User-agent: *
Disallow: /search
Allow: /search/public
Crawl-delay: 2

User-agent: RevSt-RevenueBot
Disallow: /private/
Disallow: /*.pdf$
`
  it('自分の名前のグループがあればそれを使い、無ければ * を使う', () => {
    expect(productToken(UA)).toBe('revst-revenuebot')
    const mine = parseRobotsTxt(text, UA)
    expect(isAllowed(mine, '/search?q=1')).toBe(true) // 自分のグループには /search の禁止が無い
    expect(isAllowed(mine, '/private/a')).toBe(false)
    expect(isAllowed(mine, '/docs/a.pdf')).toBe(false)
    expect(isAllowed(mine, '/docs/a.pdf?x=1')).toBe(true) // $ は末尾一致
    const other = parseRobotsTxt(text, 'OtherBot/1.0')
    expect(isAllowed(other, '/search?q=1')).toBe(false)
    expect(isAllowed(other, '/search/public/1')).toBe(true) // 長く一致した Allow が勝つ
    expect(other.crawlDelaySec).toBe(2)
  })
})

/** 時刻を進めるだけの時計（待った時間を記録する） */
function fakeClock() {
  let t = 0
  const waits: number[] = []
  return {
    now: () => t,
    sleep: async (ms: number) => {
      waits.push(ms)
      t += ms
    },
    waits,
  }
}

function fakeFetch(routes: Record<string, Array<{ status: number; body?: string; headers?: Record<string, string> }>>) {
  const calls: string[] = []
  const impl = (async (url: string | URL, init?: RequestInit) => {
    const key = String(url)
    calls.push(key)
    const queue = routes[key]
    const next = queue?.length ? (queue.length > 1 ? queue.shift()! : queue[0]) : { status: 404 }
    const response = new Response(next.body ?? '', { status: next.status, headers: next.headers })
    // 実際の fetch と同じく、redirect: manual でなければ 3xx を辿る（テストでも同じ挙動にする）
    const location = response.headers.get('location')
    if ([301, 302, 303, 307, 308].includes(response.status) && location && init?.redirect !== 'manual') {
      return impl(new URL(location, key), init)
    }
    return response
  }) as unknown as typeof fetch
  return { impl, calls }
}

describe('PoliteFetcher', () => {
  it('robots.txt で禁止されたパスは取りに行かず、Crawl-delay と最小間隔の長いほうをあける', async () => {
    const clock = fakeClock()
    const { impl, calls } = fakeFetch({
      'https://a.example/robots.txt': [{ status: 200, body: 'User-agent: *\nDisallow: /ng\nCrawl-delay: 10' }],
      'https://a.example/ok/1': [{ status: 200, body: 'one' }],
      'https://a.example/ok/2': [{ status: 200, body: 'two' }],
    })
    const f = new PoliteFetcher({ userAgent: UA, minIntervalMs: 5000, fetchImpl: impl, sleep: clock.sleep, now: clock.now })
    expect(await f.getText('https://a.example/ok/1')).toBe('one')
    expect(await f.getText('https://a.example/ok/2')).toBe('two')
    await expect(f.getText('https://a.example/ng/x')).rejects.toBeInstanceOf(RobotsDisallowedError)
    expect(calls.filter((c) => c.endsWith('robots.txt'))).toHaveLength(1) // キャッシュする
    expect(calls).not.toContain('https://a.example/ng/x')
    expect(clock.waits).toContain(10_000)
  })

  it('robots.txt が 5xx・取れないときはすべて禁止、404 はすべて許可', async () => {
    const clock = fakeClock()
    const { impl } = fakeFetch({
      'https://down.example/robots.txt': [{ status: 503 }],
      'https://none.example/x': [{ status: 200, body: 'ok' }],
    })
    const f = new PoliteFetcher({ userAgent: UA, minIntervalMs: 1000, fetchImpl: impl, sleep: clock.sleep, now: clock.now })
    await expect(f.getText('https://down.example/x')).rejects.toBeInstanceOf(RobotsDisallowedError)
    expect(await f.getText('https://none.example/x')).toBe('ok')
  })

  it('robots.txt のリダイレクトでも別のホストへは行かない', async () => {
    const clock = fakeClock()
    const { impl, calls } = fakeFetch({
      'https://a.example/robots.txt': [{ status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }],
      'http://169.254.169.254/latest/meta-data': [{ status: 200, body: 'User-agent: *' }],
    })
    const f = new PoliteFetcher({ userAgent: UA, minIntervalMs: 1000, fetchImpl: impl, sleep: clock.sleep, now: clock.now })

    await expect(f.getText('https://a.example/hotel')).rejects.toBeInstanceOf(RobotsDisallowedError)
    expect(calls).not.toContain('http://169.254.169.254/latest/meta-data')
  })

  it('リダイレクトで別のホスト・http に移ったときは本文を読まない', async () => {
    const clock = fakeClock()
    const { impl, calls } = fakeFetch({
      'https://a.example/robots.txt': [{ status: 200, body: 'User-agent: *' }],
      'https://a.example/hotel': [{ status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data' } }],
      'http://169.254.169.254/latest/meta-data': [{ status: 200, body: 'internal-metadata' }],
    })
    const f = new PoliteFetcher({ userAgent: UA, minIntervalMs: 1000, fetchImpl: impl, sleep: clock.sleep, now: clock.now })

    await expect(f.getText('https://a.example/hotel')).rejects.toThrow('リダイレクト先')
    expect(calls).not.toContain('http://169.254.169.254/latest/meta-data')
  })

  it('最初のURLが社内ネットワークなら robots.txt も取りに行かない', async () => {
    const clock = fakeClock()
    const { impl, calls } = fakeFetch({
      'http://169.254.169.254/robots.txt': [{ status: 404 }],
      'http://169.254.169.254/latest/meta-data': [{ status: 200, body: 'internal-metadata' }],
    })
    const f = new PoliteFetcher({ userAgent: UA, minIntervalMs: 1000, fetchImpl: impl, sleep: clock.sleep, now: clock.now })

    await expect(f.getText('http://169.254.169.254/latest/meta-data')).rejects.toThrow('社内ネットワーク')
    expect(calls).toEqual([])
  })

  it('同じ origin への相対リダイレクトは辿り、redirect 先の robots.txt も確かめる', async () => {
    const clock = fakeClock()
    const { impl, calls } = fakeFetch({
      'https://a.example/robots.txt': [{ status: 200, body: 'User-agent: *\nDisallow: /ng' }],
      'https://a.example/move': [{ status: 302, headers: { location: '/next?x=1' } }],
      'https://a.example/next?x=1': [{ status: 200, body: 'ok' }],
      'https://a.example/blocked-move': [{ status: 302, headers: { location: '/ng/x' } }],
      'https://a.example/ng/x': [{ status: 200, body: 'forbidden' }],
    })
    const f = new PoliteFetcher({ userAgent: UA, minIntervalMs: 1000, fetchImpl: impl, sleep: clock.sleep, now: clock.now })

    expect(await f.getText('https://a.example/move')).toBe('ok')
    expect(calls).toEqual(['https://a.example/robots.txt', 'https://a.example/move', 'https://a.example/next?x=1'])
    await expect(f.getText('https://a.example/blocked-move')).rejects.toBeInstanceOf(RobotsDisallowedError)
    expect(calls).not.toContain('https://a.example/ng/x')
  })

  it('429 は Retry-After だけ待って再試行し、回数を超えたら例外', async () => {
    const clock = fakeClock()
    const { impl, calls } = fakeFetch({
      'https://b.example/p': [{ status: 429, headers: { 'retry-after': '3' } }, { status: 200, body: 'ok' }],
      'https://b.example/q': [{ status: 503 }],
    })
    const f = new PoliteFetcher({ userAgent: UA, minIntervalMs: 1000, fetchImpl: impl, sleep: clock.sleep, now: clock.now })
    expect(await f.getText('https://b.example/p')).toBe('ok')
    expect(clock.waits).toContain(3000)
    await expect(f.getText('https://b.example/q')).rejects.toThrow('HTTP 503')
    expect(calls.filter((c) => c === 'https://b.example/q')).toHaveLength(3) // 1回＋再試行2回
  })
})

describe('createScriptedSource', () => {
  const target = { competitorId: 'c1', competitorName: '競合A', url: 'https://site.example/hotel/1' }
  const script: SiteScript = {
    key: 'jalan',
    buildRequests: (t, dates) => dates.map((d) => ({ url: `${t.url}?date=${d}`, stayDates: [d], occupancy: 2 as const })),
    parse: (html, req) => {
      const price = Number(html.match(/price=(\d+)/)?.[1])
      if (!price) throw new Error('料金が見つかりません（ページの構造が変わった可能性）')
      return [{ stayDate: req.stayDates[0], price1P: null, price2P: price, price3P: null, soldOut: false }]
    },
  }
  const dates = Array.from({ length: 120 }, (_, i) => new Date(Date.UTC(2026, 11, 1 + i)).toISOString().slice(0, 10))

  it('90日先まで・遠い日ほど間引いて取り、一部の日の失敗は飛ばす', async () => {
    const requested: string[] = []
    const fetcher = {
      getText: async (url: string) => {
        requested.push(url)
        return url.endsWith('2026-12-02') ? '<html>メンテナンス中</html>' : 'price=18000'
      },
      permit: async () => {},
    }
    const rates = await createScriptedSource(script, fetcher, { maxRequestsPerRun: 1000 }).fetch(target, dates)
    // 0〜30日は毎日（31日）、31〜60日は2日おき（15日）、61〜89日は4日おき（7日）
    expect(requested).toHaveLength(53)
    expect(requested.some((u) => u.endsWith(dates[CRAWL_MAX_DAYS_AHEAD]))).toBe(false)
    expect(rates).toHaveLength(52)
    expect(rates[0]).toMatchObject({ stayDate: '2026-12-01', price2P: 18000 })
  })

  it('1日も取れなければ例外、robots.txt の禁止はすぐ止める', async () => {
    const broken = { getText: async () => '<html></html>', permit: async () => {} }
    await expect(createScriptedSource(script, broken, { maxRequestsPerRun: 100 }).fetch(target, dates.slice(0, 3))).rejects.toThrow('1日も取れませんでした')
    let count = 0
    const forbidden = {
      getText: async (url: string) => {
        count++
        throw new RobotsDisallowedError(url)
      },
      permit: async () => {},
    }
    await expect(createScriptedSource(script, forbidden, { maxRequestsPerRun: 100 }).fetch(target, dates.slice(0, 3))).rejects.toBeInstanceOf(RobotsDisallowedError)
    expect(count).toBe(1)
  })

  it('止められた兆候があればすぐやめ、その回はもう取らない。1回の上限を超えた分は取らない', async () => {
    let count = 0
    const blocked = {
      getText: async (url: string) => {
        count++
        throw new SiteBlockedError(url, 'CAPTCHA')
      },
      permit: async () => {},
    }
    const source = createScriptedSource(script, blocked, { maxRequestsPerRun: 100 })
    await expect(source.fetch(target, dates.slice(0, 5))).rejects.toBeInstanceOf(SiteBlockedError)
    expect(await source.fetch({ ...target, competitorId: 'c2' }, dates.slice(0, 5))).toEqual([])
    expect(count).toBe(1)

    const ok = { getText: async () => 'price=10000', permit: async () => {} }
    const limited = createScriptedSource(script, ok, { maxRequestsPerRun: 3 })
    expect(await limited.fetch(target, dates.slice(0, 10))).toHaveLength(3)
    expect(await limited.fetch(target, dates.slice(0, 10))).toEqual([])
  })
})

describe('ページの判定', () => {
  it('Shift_JIS のページを読み、CAPTCHA・アクセス制限・403 をブロックとみなす', () => {
    const sjis = new Uint8Array([0x8c, 0xb3, 0x93, 0xfa]) // 「元日」
    expect(decodeHtml(sjis, 'text/html; charset=Shift_JIS')).toBe('元日')
    const withMeta = new Uint8Array([...new TextEncoder().encode('<meta charset="Shift_JIS">'), 0x8c, 0xb3])
    expect(decodeHtml(withMeta, 'text/html')).toContain('元')
    expect(detectBlock(403, null)).toBe('HTTP 403')
    expect(detectBlock(200, '<html><div class="g-recaptcha"></div></html>')).toBe('CAPTCHA')
    expect(detectBlock(200, '<title>アクセスが集中しています</title>')).toBe('アクセス制限の画面')
    expect(detectBlock(200, '<html>料金 12,000円</html>')).toBeNull()
  })

  it('人数ごとの結果を宿泊日ごとにまとめる', () => {
    expect(
      mergeRates([
        { stayDate: '2026-12-01', price1P: null, price2P: 20000, price3P: null, soldOut: false },
        { stayDate: '2026-12-01', price1P: 12000, price2P: null, price3P: null, soldOut: false },
        { stayDate: '2026-12-02', price1P: null, price2P: null, price3P: null, soldOut: true },
      ])
    ).toEqual([
      { stayDate: '2026-12-01', price1P: 12000, price2P: 20000, price3P: null, soldOut: false },
      { stayDate: '2026-12-02', price1P: null, price2P: null, price3P: null, soldOut: true },
    ])
  })
})
