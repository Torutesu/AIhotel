// Read-only first connection check. Never send screen data or credentials.
import { readFile, writeFile } from 'node:fs/promises'
import { isIP } from 'node:net'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { staging, production } from './tl-target.mjs'
/** @param {unknown} s */
function label(s) {
  if (typeof s !== 'string' || !s.trim() || s.length > 160 || s !== s.trim() ||
      /[\r\n\t]|REPLACE_|…|\.\.\.|rsk_|Bearer |https?:|@/i.test(s)) throw Error('表示名を確認してください')
  return s
}

/** @param {Record<string,any>} screen @param {typeof fetch} [request] */
export async function onboarding(screen, request = fetch, target = 'staging') {
  if (!['staging','production'].includes(target)) throw Error('接続先が不正です')
  const origin = target === 'production' ? production : staging
  if (origin === production && screen.facilityId !== 'V68075') throw Error('施設ID不一致')
  if (!(screen.origin === 'https://tl-lincoln.net' || screen.origin === 'https://www.tl-lincoln.net') || screen.view !== 'プラン・料金一覧' ||
      screen.facilityName !== 'はいむるぶし' || screen.edit || !Array.isArray(screen.days) || !screen.days.length ||
      !Number.isFinite(Date.parse(screen.observedAt))) throw Error('施設または取得画面を確認してください')
  const facilityId = label(screen.facilityId), netGroup = label(screen.netGroup)
  /** @type {string[]} */
  let plans = []
  for (const day of screen.days) {
    if (!Array.isArray(day.rows) || !day.rows.length) throw Error('プランを確認してください')
    const names = day.rows.map((/** @type {{plan: unknown}} */ row) => label(row.plan)).sort()
    if (new Set(names).size !== names.length || (plans.length && JSON.stringify(plans) !== JSON.stringify(names))) throw Error('プラン不一致')
    plans = names
  }
  /** @param {string} path */
  const check = (path) => request(origin + path, { redirect: 'manual', credentials: 'omit', signal: AbortSignal.timeout(10000) }).catch(() => null)
  const [trace, status] = await Promise.all([check('/cdn-cgi/trace'), check('/api/v1/integrations/status')])
  const ip = trace?.ok ? (await trace.text()).match(/^ip=([^\s]+)$/m)?.[1] : undefined
  return { origin, facilityId, facilityName: screen.facilityName, netGroup, plans,
    observedAt: new Date(screen.observedAt).toISOString(), checkedAt: new Date().toISOString(),
    sourceIp: ip && isIP(ip) ? ip : null, unauthenticatedStatus: status?.status ?? null }
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const screen = JSON.parse((await readFile(process.argv[2], 'utf8')).replace(/^\uFEFF/, ''))
    if (process.argv.length > 5) throw Error('引数が不正です')
    const result = await onboarding(screen, fetch, process.argv[4])
    await writeFile(process.argv[3], JSON.stringify(result, null, 2), { mode: 0o600, flag: 'wx' })
    console.log('接続確認ファイル作成済み。施設情報の送信・料金変更はありません。')
  } catch {
    console.error('確認できません。施設名、プラン、入力ファイル、出力先の重複を確認してください。')
    process.exitCode = 1
  }
}
