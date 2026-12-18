import { observationCsv } from './observation.mjs'
import { readFile, mkdir, writeFile, link, unlink, access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { addDays, todayJst, parseDate } from './dates.mjs'
import { validateConfig, stripJsonComments } from './config.mjs'

/** @param {unknown} x */
function required(x) {
  if (typeof x !== 'string' || !x.trim() || x !== x.trim() || /REPLACE_|…|\.\.\.|[\r\n]/.test(x)) throw Error('未確定・省略表示')
  return x
}
/** @param {string[]} values @param {string[]} expected */
function samePlans(values, expected) {
  if (!Array.isArray(values) || !Array.isArray(expected) || !expected.length ||
      new Set(values.map(required)).size !== values.length || values.length !== expected.length ||
      !expected.map(required).every(v => values.includes(v)) || new Set(expected).size !== expected.length) throw Error('対象プラン不一致')
}
/** @param {string} date */
function day(date) {
  if (parseDate(required(date)) !== date) throw Error('日付不正')
  return date
}
/** @param {string} code */
function rank(code) {
  if (!/^[A-Z]{1,2}$/.test(required(code))) throw Error('TLランク不明')
  return code
}

/** Local screen evidence only. No login, TL write or authority to approve.
 * @param {Record<string,any>} config @param {Record<string,any>} screen
 * @param {Record<string,any>} request @param {Date} [now]
 */
export function inspectScreen(config, screen, request, now = new Date()) {
  const scope = config.tlScreen
  const ds = config.datasets[0]
  if (config.datasets.length !== 1 || ds.kind !== 'site-controller-rates' || ds.file !== 'tl-rates.csv' ||
      ds.columns.date !== '宿泊日' || ds.columns.rankCode !== '料金ランク' ||
      !(screen.origin === 'https://tl-lincoln.net' || screen.origin === 'https://www.tl-lincoln.net') ||
      required(scope.facilityId) !== screen.facilityId || required(scope.facilityName) !== screen.facilityName ||
      required(scope.netGroup) !== screen.netGroup || request.netGroup !== scope.netGroup ||
      required(config.expectedHotelId) !== request.hotelId || required(ds.rateGroupCode) !== request.rateGroupCode ||
      typeof ds.roomTypeCode !== 'string' || (ds.roomTypeCode !== '' && !required(ds.roomTypeCode)) || ds.roomTypeCode !== request.roomTypeCode) throw Error('接続先・施設・料金グループ不一致')
  samePlans(request.plans, scope.plans)
  const age = now.getTime() - Date.parse(required(screen.observedAt))
  if (!Number.isFinite(age) || age < 0 || age > 300000) throw Error('画面を再取得してください')
  const from = day(request.from), to = day(request.to)
  if (from > to || !Array.isArray(screen.days) || !screen.days.length || screen.days.length > 401) throw Error('取得範囲不正')
  const rows = screen.days.map((d, i) => {
    if (d.date !== addDays(from, i) || d.date > to || !Array.isArray(d.rows)) throw Error('日付抜け・重複')
    samePlans(d.rows.map((/** @type {{plan:string}} */ r) => r.plan), scope.plans)
    const code = rank(d.rows[0].rank)
    if (!d.rows.every((/** @type {{rank:string}} */ r) => r.rank === code)) throw Error('プラン間でランクが異なります')
    return { date: d.date, code }
  })
  if (rows.at(-1)?.date !== to) throw Error('取得期間不足')
  if (request.mode === 'read' && screen.view === 'プラン・料金一覧' && !screen.edit) {
    return observationCsv(config, new Date(screen.observedAt).toISOString(), rows.map(r => r.date + ',' + r.code))
  }
  if (from !== to || from < todayJst(now) || rank(request.before) === rank(request.after)) throw Error('変更日・ランク不正')
  if (request.mode === 'verify' && screen.view === 'プラン・料金一覧' && !screen.edit && rows[0].code === request.after &&
      Date.parse(screen.observedAt) > Date.parse(request.sentAt) && Date.parse(request.sentAt) >= Date.parse(request.preparedAt)) return '再読込した全対象が一致'
  const edit = screen.edit
  if (request.mode !== 'prepare' || rows[0].code !== request.before || screen.view !== 'ランク一括' ||
      !Array.isArray(edit?.changes) || edit.changes.length !== 1 || edit.changes[0].date !== from ||
      edit.changes[0].rank !== request.after || edit.otherChanges !== false ||
      edit.button !== '送信して処理を続ける') throw Error('変更条件不一致・再送禁止')
  samePlans(edit.leftPlans, scope.plans)
  return '送信前照合のみ完了（未送信）'
}

/** @param {string[]} args */
async function main([configPath, requestPath, screenPath]) {
  const [config, request, screen] = await Promise.all([configPath, requestPath, screenPath].map(async p =>
    JSON.parse(stripJsonComments((await readFile(p, 'utf8')).replace(/^\uFEFF/, '')))))
  const agent = validateConfig(config, resolve(configPath))
  const paused = await access(join(agent.stateDir, 'auth-required.json')).then(() => true, e => {
    if (e.code !== 'ENOENT') throw e
    return false
  })
  if (paused) throw Error('認証待ち')
  const result = inspectScreen(config, screen, request)
  if (request.mode !== 'read') return console.log(result)
  await mkdir(agent.workDir, { recursive: true })
  const temp = join(agent.workDir, randomUUID() + '.tmp')
  await writeFile(temp, result, { flag: 'wx', mode: 0o600 })
  try { await link(temp, join(agent.workDir, 'tl-rates.csv')) }
  finally { await unlink(temp) }
  console.log('照合済みCSV作成（未送信）')
}
if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch(() => { console.error('TL照合失敗。設定・画面・認証状態・残存CSVを確認し送信を中止してください。'); process.exitCode = 1 })
}
