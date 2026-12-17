import dns from 'node:dns'
import { BlockList, isIP, type LookupFunction } from 'node:net'
import { Agent, buildConnector, fetch as undiciFetch, type RequestInit as UndiciRequestInit } from 'undici'

// 競合サイト巡回の外向き HTTP を社内ネットワークから隔てる。
// 設定タブに入る競合 URL はテナント側が編集できるため、直接の IP 指定だけでなく、
// 名前解決の結果が社内アドレスになるホスト名も接続時に拒否する。

const blockList = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const) blockList.addSubnet(network, prefix, 'ipv4')
for (const [network, prefix] of [
  ['::', 96],
  ['64:ff9b::', 96],
  ['64:ff9b:1::', 48],
  ['100::', 64],
  ['2001::', 23],
  ['2001:db8::', 32],
  ['2002::', 16],
  ['3fff::', 20],
  ['5f00::', 16],
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const) blockList.addSubnet(network, prefix, 'ipv6')

export class BlockedCrawlAddressError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'BlockedCrawlAddressError'
  }
}

/** 社内・リンクローカル・予約済みのアドレスか */
export function isBlockedCrawlAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 0) return false
  // IPv4 埋め込みは、埋め込んだ先がグローバルでも巡回には使わない（IPv4 として普通に指定できるため）。
  // BlockList にこの範囲を入れると IPv4 全体まで止まってしまうので、ここで個別に見る
  if (family === 6 && address.toLowerCase().startsWith('::ffff:')) return true
  return blockList.check(address, family === 4 ? 'ipv4' : 'ipv6')
}

function hostnameWithoutBrackets(hostname: string): string {
  return hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
}

/** 巡回に使ってよい URL か。IP 直指定は DNS を通らないのでここで止める */
export function assertPublicCrawlUrl(rawUrl: string): void {
  const url = new URL(rawUrl)
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('巡回のURLは http:// または https:// にしてください')
  if (url.username || url.password) throw new Error('巡回のURLにユーザー情報は入れられません')
  if (isBlockedCrawlAddress(hostnameWithoutBrackets(url.hostname))) {
    throw new BlockedCrawlAddressError('社内ネットワーク・予約済みアドレスへの巡回はできません')
  }
}

function assertPublicLookupResult(address: string | dns.LookupAddress[]): void {
  const addresses = typeof address === 'string' ? [address] : address.map((a) => a.address)
  if (addresses.length === 0) throw new Error('巡回先の名前解決結果がありません')
  const blocked = addresses.find(isBlockedCrawlAddress)
  // 1つでも社内アドレスを返す DNS は使わない。パブリックな方だけを選ぶと、
  // 攻撃者が返す順番で経路を誘導できるため
  if (blocked) throw new BlockedCrawlAddressError(`巡回先の名前解決が社内ネットワーク・予約済みアドレスを返しました: ${blocked}`)
}

/** dns.lookup を包み、接続のたびの解決結果が社内アドレスなら接続させない。テストでは差し替える */
export function createCrawlLookup(lookupImpl: LookupFunction = dns.lookup as LookupFunction): LookupFunction {
  return (hostname, options, callback) => {
    lookupImpl(hostname, options, (err, address, family) => {
      if (err) return callback(err, address, family)
      try {
        assertPublicLookupResult(address)
      } catch (error) {
        return callback(error as NodeJS.ErrnoException, '', undefined)
      }
      callback(null, address, family)
    })
  }
}

const connector = buildConnector({ lookup: createCrawlLookup() })
const crawlConnector: buildConnector.connector = (options, callback) => {
  // IP 直指定では dns.lookup が呼ばれないので、実際に張る接続先でも必ず確かめる
  if (isBlockedCrawlAddress(hostnameWithoutBrackets(options.hostname))) {
    return callback(new BlockedCrawlAddressError('社内ネットワーク・予約済みアドレスへの巡回はできません'), null)
  }
  connector(options, callback)
}
const crawlDispatcher = new Agent({ connect: crawlConnector })

/** 巡回専用の fetch。DNS の解決結果を接続ごとに検査し、DNS rebinding で社内へ向かないようにする */
export function crawlFetch(input: string | URL | Request, init?: RequestInit): Promise<Response> {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  assertPublicCrawlUrl(url)
  // redirect は必ず手動にする。自動で辿らせると、リダイレクト先のURL文字列をここでは検査できない
  const request = { ...(init as object), redirect: 'manual', dispatcher: crawlDispatcher } as UndiciRequestInit
  return undiciFetch(url, request) as unknown as Promise<Response>
}
