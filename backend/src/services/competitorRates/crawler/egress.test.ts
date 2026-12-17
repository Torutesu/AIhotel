import { describe, expect, it } from 'vitest'
import type { LookupFunction } from 'node:net'
import { assertPublicCrawlUrl, createCrawlLookup, isBlockedCrawlAddress } from './egress.js'

describe('crawler egress protection', () => {
  it.each([
    '127.0.0.1',
    '10.0.0.8',
    '172.16.0.1',
    '192.168.1.1',
    '169.254.169.254',
    '100.64.0.1',
    '224.0.0.1',
    '240.0.0.1',
    '::1',
    'fc00::1',
    'fe80::1',
    'ff02::1',
    '::ffff:8.8.8.8',
    '::7f00:1',
    '2002:7f00:1::',
    'fec0::1',
    '64:ff9b::7f00:1',
  ])('社内・予約済みアドレス %s を止める', (address) => {
    expect(isBlockedCrawlAddress(address)).toBe(true)
  })

  it.each(['8.8.8.8', '93.184.216.34', '2001:4860:4860::8888'])('グローバルアドレス %s は止めない', (address) => {
    expect(isBlockedCrawlAddress(address)).toBe(false)
  })

  it.each([
    'http://127.0.0.1/',
    'http://2130706433/',
    'http://0x7f000001/',
    'http://169.254.169.254/latest/meta-data',
    'http://[::1]/',
  ])('IP直指定の社内URL %s を拒否する', (url) => {
    expect(() => assertPublicCrawlUrl(url)).toThrow('社内ネットワーク')
  })

  it('http(s)以外とユーザー情報つきURLも拒否する', () => {
    expect(() => assertPublicCrawlUrl('file:///etc/passwd')).toThrow('http:// または https://')
    expect(() => assertPublicCrawlUrl('https://user:pass@example.com/')).toThrow('ユーザー情報')
  })

  const lookupResult = (lookup: LookupFunction, hostname = 'target.example') =>
    new Promise<{ err: NodeJS.ErrnoException | null; address: unknown }>((resolve) => {
      lookup(hostname, { all: true }, (err, address) => resolve({ err, address }))
    })

  it('DNSの解決結果に社内アドレスが1つでもあれば接続前に失敗にする', async () => {
    const base: LookupFunction = (_hostname, _options, callback) => {
      callback(null, [
        { address: '93.184.216.34', family: 4 },
        { address: '169.254.169.254', family: 4 },
      ])
    }
    const lookup = createCrawlLookup(base)

    const result = await lookupResult(lookup)
    expect(result.err).toBeInstanceOf(Error)
    expect(result.err?.message).toContain('社内ネットワーク')
  })

  it('DNSの解決結果がすべてグローバルならそのまま返す', async () => {
    const base: LookupFunction = (_hostname, _options, callback) => {
      callback(null, [{ address: '93.184.216.34', family: 4 }])
    }
    const lookup = createCrawlLookup(base)

    const result = await lookupResult(lookup)
    expect(result.err).toBeNull()
    expect(result.address).toEqual([{ address: '93.184.216.34', family: 4 }])
  })
})
