// @ts-check
// 設定ファイル（config.json）。現地で書き換えるので、// のコメントを書けるようにする
import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, resolve } from 'node:path'
import { DATASETS } from './datasets.mjs'

/**
 * @typedef {{
 *   kind: string,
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
 * @param {unknown} raw
 * @param {string} configPath
 * @returns {AgentConfig}
 */
export function validateConfig(raw, configPath) {
  const problems = []
  const c = /** @type {Record<string, any>} */ (raw && typeof raw === 'object' ? raw : {})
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
  } else if (apiUrl.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(apiUrl.hostname)) {
    // 文字の先頭だけを見ると http://localhost.example.com のような別ホストを通してしまう
    problems.push('apiBaseUrl は https にしてください（http は手元の試験だけ）')
  }
  const cred = c.credential ?? { type: 'windows', target: 'revst-integration' }
  if (!((cred.type === 'windows' && typeof cred.target === 'string') || (cred.type === 'env' && typeof cred.name === 'string'))) {
    problems.push('credential は { "type": "windows", "target": "revst-integration" } か { "type": "env", "name": "REVST_INTEGRATION_KEY" } にしてください')
  }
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
    if (!DATASETS[d?.kind]) problems.push(`${where}.kind は ${Object.keys(DATASETS).join('・')} のどれかにしてください`)
    if (seen.has(d?.kind)) problems.push(`${where}: ${d?.kind} が2回あります`)
    seen.add(d?.kind)
    if (typeof d?.file !== 'string' || d.file === '') problems.push(`${where}.file（CSV のファイル名。* が使えます）を書いてください`)
    if (!d?.columns || typeof d.columns !== 'object') problems.push(`${where}.columns（列の対応表）を書いてください`)
    if (d?.encoding && !['utf-8', 'shift_jis', 'auto'].includes(d.encoding)) problems.push(`${where}.encoding は utf-8・shift_jis・auto のどれかにしてください`)
    if (d?.mode && !['replace', 'upsert'].includes(d.mode)) problems.push(`${where}.mode は replace か upsert にしてください`)
    if (d?.required !== undefined && typeof d.required !== 'boolean') problems.push(`${where}.required は true か false にしてください`)
    if (d?.headerRow !== undefined && (!Number.isInteger(d.headerRow) || d.headerRow < 0)) problems.push(`${where}.headerRow は0以上の整数にしてください`)
    if (d?.delimiter !== undefined && (typeof d.delimiter !== 'string' || d.delimiter.length !== 1)) problems.push(`${where}.delimiter は1文字にしてください`)
    if (d?.window !== undefined) {
      if (!d.window || typeof d.window !== 'object') {
        problems.push(`${where}.window は { "pastDays": 7, "futureDays": 365 } の形にしてください`)
      } else {
        for (const key of ['pastDays', 'futureDays']) {
          if (d.window[key] !== undefined && (!Number.isInteger(d.window[key]) || d.window[key] < 0)) problems.push(`${where}.window.${key} は0以上の整数にしてください`)
        }
      }
    }
  }
  if (problems.length > 0) throw new Error(`設定ファイル（${configPath}）に誤りがあります:\n- ${problems.join('\n- ')}`)

  return {
    apiBaseUrl: c.apiBaseUrl,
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
