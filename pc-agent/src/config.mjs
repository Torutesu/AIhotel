// @ts-check
// 設定ファイル（config.json）。現地で書き換えるので、// のコメントを書けるようにする
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { DATASETS } from './datasets.mjs'

/**
 * @typedef {{
 *   kind: string,
 *   rateGroupCode?: string,
 *   roomTypeCode?: string,
 *   file: string,
 *   encoding?: import('./csv.mjs').CsvEncoding,
 *   delimiter?: string,
 *   headerRow?: number,
 *   required?: boolean,
 *   mode?: 'replace' | 'upsert',
 *   window?: { pastDays?: number, futureDays?: number },
 *   columns: Record<string, import('./convert.mjs').ColumnSpec>,
 *   skip?: import('./convert.mjs').SkipRule[],
 * }} DatasetConfig
 *
 * @typedef {{
 *   apiBaseUrl: string,
 *   expectedHotelId: string,
 *   tlScreen?: Record<string,any>,
 *   reservationSnapshots: boolean,
 *   credential: import('./credential.mjs').CredentialSpec,
 *   workDir: string,
 *   stateDir: string,
 *   afterSend: 'delete' | 'keep',
 *   maxSourceAgeHours: number,
 *   outboxMaxDays: number,
 *   logRetentionDays: number,
 *   businessDate: import('./businessDate.mjs').BusinessDateSpec,
 *   datasets: DatasetConfig[],
 *   configPath: string,
 * }} AgentConfig
 */

/** // と /* *\/ のコメントを外す（文字列の中は残す） @param {string} text */
export function stripJsonComments(text) {
  let out = ''
  let inString = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      out += ch
      if (ch === '\\') {
        out += text[++i] ?? ''
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      out += ch
    } else if (ch === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') i++
      out += '\n'
    } else if (ch === '/' && text[i + 1] === '*') {
      i += 2
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) i++
      i++
    } else {
      out += ch
    }
  }
  return out
}

/**
 * 列の対応表の1項目の形を確かめる。実行時に TypeError になったり、map の typo を黙って無視したりしないようにする
 * @param {unknown} spec
 * @param {string} label
 * @param {string[]} problems
 */
function validateColumnSpec(spec, label, problems) {
  if (typeof spec === 'string') {
    if (spec.trim() === '') problems.push(`${label} は空文字にできません`)
    return
  }
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) {
    problems.push(`${label} は列の名前・{ "column": "列" }・{ "concat": [...] }・{ "sum": [...] }・{ "value": 値 } のどれかにしてください`)
    return
  }
  const o = /** @type {Record<string, any>} */ (spec)
  const kindKeys = ['column', 'concat', 'sum', 'value']
  const kinds = kindKeys.filter((key) => Object.prototype.hasOwnProperty.call(o, key))
  if (kinds.length !== 1) {
    problems.push(`${label} には column・concat・sum・value のどれか1つを書いてください`)
    return
  }
  const kind = kinds[0]
  const allowed = /** @type {Record<string, string[]>} */ ({
    column: ['column', 'map', 'default'],
    concat: ['concat', 'separator'],
    sum: ['sum'],
    value: ['value'],
  })[kind]
  const extra = Object.keys(o).filter((key) => !allowed.includes(key))
  if (extra.length > 0) problems.push(`${label} の ${extra.join('・')} は使えない項目です`)
  if (kind === 'column') {
    if (typeof o.column !== 'string' || o.column.trim() === '') problems.push(`${label}.column は列の名前か #番号を文字列で書いてください`)
    if (o.map !== undefined && (!o.map || typeof o.map !== 'object' || Array.isArray(o.map))) problems.push(`${label}.map は対応表（オブジェクト）にしてください`)
  }
  if (kind === 'concat' || kind === 'sum') {
    const values = o[kind]
    if (!Array.isArray(values) || values.length === 0 || !values.every((v) => typeof v === 'string' && v.trim() !== '')) {
      problems.push(`${label}.${kind} は列の文字列を1つ以上並べた配列にしてください`)
    }
  }
  if (kind === 'concat' && o.separator !== undefined && typeof o.separator !== 'string') {
    problems.push(`${label}.separator は文字列にしてください`)
  }
}

/**
 * オブジェクトの使えない項目を返す。現地で書き換える設定なので、綴りの違う項目を黙って無視しない
 * @param {unknown} value
 * @param {string[]} allowed
 */
function extraKeys(value, allowed) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return []
  return Object.keys(value).filter((key) => !allowed.includes(key))
}

const TOP_LEVEL_KEYS = ['expectedHotelId', 'tlScreen', 'reservationSnapshots', 'apiBaseUrl', 'credential', 'workDir', 'stateDir', 'afterSend', 'maxSourceAgeHours', 'outboxMaxDays', 'logRetentionDays', 'businessDate', 'datasets']
const DATASET_KEYS = ['rateGroupCode', 'roomTypeCode', 'kind', 'file', 'encoding', 'delimiter', 'headerRow', 'required', 'mode', 'window', 'columns', 'skip']

/**
 * @param {unknown} raw
 * @param {string} configPath
 * @returns {AgentConfig}
 */
export function validateConfig(raw, configPath) {
  const problems = []
  const c = /** @type {Record<string, any>} */ (raw && typeof raw === 'object' ? raw : {})
  const topExtra = extraKeys(c, TOP_LEVEL_KEYS)
  if (topExtra.length > 0) problems.push(`使えない設定項目があります: ${topExtra.join('・')}`)
  const base = dirname(configPath)
  /** @param {unknown} p */
  const abs = (p) => (typeof p === 'string' ? (isAbsolute(p) ? p : resolve(base, p)) : '')

  let apiUrl = null
  if (typeof c.apiBaseUrl === 'string') {
    try {
      apiUrl = new URL(c.apiBaseUrl)
    } catch {
      apiUrl = null
    }
  }
  if (!apiUrl || !['https:', 'http:'].includes(apiUrl.protocol)) {
    problems.push('apiBaseUrl（レブストの URL）を https:// から書いてください')
  } else if (apiUrl.username || apiUrl.password || apiUrl.pathname !== '/' || apiUrl.search || apiUrl.hash ||
      ![apiUrl.origin, apiUrl.origin + '/'].includes(c.apiBaseUrl)) {
    problems.push('apiBaseUrl は接続先のオリジンだけを指定してください')
  } else if (apiUrl.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(apiUrl.hostname)) {
    // 文字の先頭だけを見ると http://localhost.example.com のような別ホストを通してしまう
    problems.push('apiBaseUrl は https にしてください（http は手元の試験だけ）')
  }
  if (typeof c.expectedHotelId !== 'string' || !c.expectedHotelId.trim()) problems.push('expectedHotelId（送信先の施設ID）を必ず指定してください')
  const cred = c.credential ?? { type: 'windows', target: 'revst-integration' }
  if (!((cred.type === 'windows' && typeof cred.target === 'string') || (cred.type === 'env' && typeof cred.name === 'string'))) {
    problems.push('credential は { "type": "windows", "target": "revst-integration" } か { "type": "env", "name": "REVST_INTEGRATION_KEY" } にしてください')
  }
  const credExtra = extraKeys(cred, ['type', 'target', 'name'])
  if (credExtra.length > 0) problems.push(`credential の ${credExtra.join('・')} は使えない項目です`)
  if (c.afterSend !== undefined && !['delete', 'keep'].includes(c.afterSend)) {
    problems.push('afterSend は delete（送った CSV を消す）か keep（残す）にしてください')
  }
  for (const key of ['workDir', 'stateDir']) {
    if (c[key] !== undefined && (typeof c[key] !== 'string' || c[key].trim() === '')) problems.push(`${key} はフォルダのパスを文字列で書いてください`)
  }
  const bd = c.businessDate ?? { type: 'none' }
  if (!['none', 'file', 'daily-data'].includes(bd.type) || (bd.type === 'file' && typeof bd.path !== 'string')) {
    problems.push('businessDate は none・file（path が要る）・daily-data のどれかにしてください')
  } else if (bd.expected !== undefined && !['today', 'yesterday'].includes(bd.expected)) {
    problems.push('businessDate.expected は today か yesterday にしてください')
  }
  const bdExtra = extraKeys(bd, ['type', 'path', 'expected'])
  if (bdExtra.length > 0) problems.push(`businessDate の ${bdExtra.join('・')} は使えない項目です`)
  if (!Array.isArray(c.datasets) || c.datasets.length === 0) problems.push('datasets に送るデータを1つ以上書いてください')

  // 日数・時間を読めない値（"abc" など）のまま進めると、NaN との比較が全部 false になり、
  // 古い CSV を止めたり期限切れの未送信データを消したりする処理が働かない
  /**
   * @param {unknown} value
   * @param {number} fallback
   * @param {string} label
   */
  const positiveNumber = (value, fallback, label) => {
    const n = Number(value ?? fallback)
    if (!Number.isFinite(n) || n <= 0) problems.push(`${label} は0より大きい数にしてください`)
    return n
  }
  const maxSourceAgeHours = positiveNumber(c.maxSourceAgeHours, 24, 'maxSourceAgeHours')
  const outboxMaxDays = positiveNumber(c.outboxMaxDays, 14, 'outboxMaxDays')
  const logRetentionDays = positiveNumber(c.logRetentionDays, 400, 'logRetentionDays')

  const seen = new Set()
  for (const [i, d] of (Array.isArray(c.datasets) ? c.datasets : []).entries()) {
    const where = `datasets[${i}]`
    const datasetExtra = extraKeys(d, DATASET_KEYS)
    if (datasetExtra.length > 0) problems.push(`${where} の ${datasetExtra.join('・')} は使えない項目です`)
    if (!DATASETS[d?.kind]) problems.push(`${where}.kind は ${Object.keys(DATASETS).join('・')} のどれかにしてください`)
    if (d?.kind === 'site-controller-rates' && (typeof d.rateGroupCode !== 'string' || !d.rateGroupCode.trim())) problems.push(`${where}.rateGroupCode（TLの料金グループ）を指定してください`)
    if (seen.has(d?.kind)) problems.push(`${where}: ${d?.kind} が2回あります`)
    seen.add(d?.kind)
    if (typeof d?.file !== 'string' || d.file === '') problems.push(`${where}.file（CSV のファイル名。* が使えます）を書いてください`)
    if (!d?.columns || typeof d.columns !== 'object' || Array.isArray(d.columns)) {
      problems.push(`${where}.columns（列の対応表）を書いてください`)
    } else {
      for (const [target, spec] of Object.entries(d.columns)) {
        if (DATASETS[d?.kind] && !DATASETS[d.kind].fields[target]) problems.push(`${where}.columns.${target} は ${d.kind} の送る項目にありません`)
        validateColumnSpec(spec, `${where}.columns.${target}`, problems)
      }
    }
    if (d?.encoding && !['utf-8', 'shift_jis', 'auto'].includes(d.encoding)) problems.push(`${where}.encoding は utf-8・shift_jis・auto のどれかにしてください`)
    if (d?.mode && !['replace', 'upsert'].includes(d.mode)) problems.push(`${where}.mode は replace か upsert にしてください`)
    if (d?.required !== undefined && typeof d.required !== 'boolean') problems.push(`${where}.required は true か false にしてください`)
    if (d?.headerRow !== undefined && (!Number.isInteger(d.headerRow) || d.headerRow < 0)) problems.push(`${where}.headerRow は0以上の整数にしてください`)
    if (d?.delimiter !== undefined && (typeof d.delimiter !== 'string' || d.delimiter.length !== 1)) problems.push(`${where}.delimiter は1文字にしてください`)
    if (d?.skip !== undefined) {
      if (!Array.isArray(d.skip)) {
        problems.push(`${where}.skip は条件の配列にしてください`)
      } else {
        for (const [j, rule] of d.skip.entries()) {
          const label = `${where}.skip[${j}]`
          if (!rule || typeof rule !== 'object' || Array.isArray(rule)) {
            problems.push(`${label} は { "column": "状態", "equals": ["仮"] } の形にしてください`)
            continue
          }
          const r = /** @type {Record<string, any>} */ (rule)
          if (typeof r.column !== 'string' || r.column.trim() === '') problems.push(`${label}.column は列の名前か #番号を文字列で書いてください`)
          if (r.equals !== undefined && (!Array.isArray(r.equals) || !r.equals.every((v) => typeof v === 'string'))) {
            problems.push(`${label}.equals は文字列の配列にしてください`)
          }
          if (r.empty !== undefined && typeof r.empty !== 'boolean') problems.push(`${label}.empty は true か false にしてください`)
          const ruleExtra = extraKeys(r, ['column', 'equals', 'empty'])
          if (ruleExtra.length > 0) problems.push(`${label} の ${ruleExtra.join('・')} は使えない項目です`)
          const hasEquals = Array.isArray(r.equals) && r.equals.length > 0
          if (!hasEquals && r.empty !== true) problems.push(`${label} には equals か empty: true を書いてください`)
        }
      }
    }
    if (d?.window !== undefined) {
      if (!d.window || typeof d.window !== 'object') {
        problems.push(`${where}.window は { "pastDays": 7, "futureDays": 365 } の形にしてください`)
      } else {
        const windowExtra = extraKeys(d.window, ['pastDays', 'futureDays'])
        if (windowExtra.length > 0) problems.push(`${where}.window の ${windowExtra.join('・')} は使えない項目です`)
        for (const key of ['pastDays', 'futureDays']) {
          if (d.window[key] !== undefined && (!Number.isInteger(d.window[key]) || d.window[key] < 0)) problems.push(`${where}.window.${key} は0以上の整数にしてください`)
        }
      }
    }
  }
  if (seen.has('site-controller-rates') && (!c.tlScreen || c.datasets.length !== 1 || c.apiBaseUrl !== 'https://staging.revenewstream.com')) problems.push('TL画面取得には専用設定と承認済みのステージングURLが必要です')
  if (!Number.isFinite(Number(c.maxSourceAgeHours ?? 24)) || Number(c.maxSourceAgeHours ?? 24) <= 0) problems.push('maxSourceAgeHours が不正です')
  if (problems.length > 0) throw new Error(`設定ファイル（${configPath}）に誤りがあります:\n- ${problems.join('\n- ')}`)

  return {
    apiBaseUrl: c.apiBaseUrl,
    expectedHotelId: c.expectedHotelId.trim(),
    tlScreen: c.tlScreen,
    reservationSnapshots: c.reservationSnapshots === true,
    credential: cred,
    workDir: abs(c.workDir ?? './work'),
    stateDir: abs(c.stateDir ?? './state'),
    afterSend: c.afterSend === 'keep' ? 'keep' : 'delete',
    maxSourceAgeHours,
    outboxMaxDays,
    logRetentionDays,
    businessDate: bd,
    datasets: [...c.datasets].sort((a, b) => DATASETS[a.kind].order - DATASETS[b.kind].order),
    configPath,
  }
}

/** @param {string} path */
export async function loadConfig(path) {
  const configPath = resolve(path)
  let text
  try {
    text = await readFile(configPath, 'utf8')
  } catch {
    throw new Error(`設定ファイル（${configPath}）がありません。config.example.json をコピーして作ってください`)
  }
  let raw
  try {
    raw = JSON.parse(stripJsonComments(text.replace(/^﻿/, '')))
  } catch (error) {
    throw new Error(`設定ファイルが JSON として読めません: ${error instanceof Error ? error.message : String(error)}`)
  }
  return validateConfig(raw, configPath)
}
