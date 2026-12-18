// @ts-check
import { parseDate } from './dates.mjs'
import { isPiiHeader } from './pii.mjs'

/**
 * 列の指定。
 * - "受付日" … 見出しが「受付日」の列（見出し無しの CSV は "#3" で3列目）
 * - { column, map, default } … 値を対応表で読み替える（map に無い値は default。default も無ければエラー）
 * - { concat: [列, 列], separator } … 列をつなぐ（予約番号＋枝番など）
 * - { sum: [列, 列] } … 数を足す（大人＋子供など）
 * - { value } … 固定の値
 * @typedef {string | { column: string, map?: Record<string, unknown>, default?: unknown }
 *   | { concat: string[], separator?: string } | { sum: string[] } | { value: unknown }} ColumnSpec
 */

/** @typedef {'date' | 'int' | 'number' | 'bool' | 'string' | 'dateTime'} FieldType */
/** @typedef {{ type: FieldType, required?: boolean, enum?: readonly string[], min?: number, max?: number, maxLength?: number, nullable?: boolean }} FieldDef */

/** @param {string} spec @param {string[]} headers */
function columnIndex(spec, headers) {
  const byNumber = /^#(\d+)$/.exec(spec)
  if (byNumber) return Number(byNumber[1]) - 1
  return headers.indexOf(spec)
}

/** @param {ColumnSpec} spec @returns {string[]} */
export function referencedColumns(spec) {
  if (typeof spec === 'string') return [spec]
  if ('column' in spec) return [spec.column]
  if ('concat' in spec) return spec.concat
  if ('sum' in spec) return spec.sum
  return []
}

/**
 * 1つの列参照を確かめる
 * @param {string} target
 * @param {string} col
 * @param {string[]} headers
 * @param {string[]} problems
 * @param {boolean} checkPii
 */
function checkColumnReference(target, col, headers, problems, checkPii = true) {
  const index = columnIndex(col, headers)
  // #5 のような列番号でも、見出しのある CSV では実際の見出しで個人情報か確かめる
  const header = index >= 0 && /^#(\d+)$/.test(col) ? headers[index] : col
  const label = header && header !== col ? `${col}（${header}）` : col
  if (checkPii && header && isPiiHeader(header)) problems.push(`「${target}」が個人情報の列「${label}」を指しています。個人情報は送れません`)
  if (index < 0) problems.push(`「${target}」の列「${col}」が CSV にありません`)
  // 同じ見出しが複数あるとき indexOf は先頭の列を黙って使う。違う列を取り込むと気付けないので、
  // 名前で指されているときだけ設定エラーにする（#3 のような列番号なら一意に指定できる）
  if (index >= 0 && !/^#(\d+)$/.test(col) && headers.filter((h) => h === col).length > 1) {
    problems.push(`「${target}」の列「${col}」の見出しが CSV に複数あります。列番号（#1 など）で指定してください`)
  }
}

/**
 * 対応表が CSV の列と合っているか、個人情報の列を指していないかを確かめる
 * @param {Record<string, ColumnSpec>} columns
 * @param {string[]} headers
 * @param {Record<string, FieldDef>} fields
 * @param {SkipRule[]} [skip]
 * @returns {string[]} 問題の一覧（空なら OK）
 */
export function checkMapping(columns, headers, fields, skip = []) {
  const problems = []
  for (const [target, spec] of Object.entries(columns)) {
    if (!fields[target]) problems.push(`「${target}」は送る項目にありません（${Object.keys(fields).join('・')}）`)
    for (const col of referencedColumns(spec)) {
      checkColumnReference(target, col, headers, problems)
    }
  }
  for (const [i, rule] of skip.entries()) {
    if (typeof rule?.column !== 'string' || rule.column === '') {
      problems.push(`送らない条件${i + 1}には列を指定してください`)
    } else {
      // 条件に使った値は送らず、その行を捨てる判断だけに使う。個人情報の列でも送る項目にしない限り止めない
      checkColumnReference(`送らない条件${i + 1}`, rule.column, headers, problems, false)
    }
  }
  for (const [name, def] of Object.entries(fields)) {
    if (def.required && !(name in columns)) problems.push(`必須の項目「${name}」の列が指定されていません`)
  }
  return problems
}

/** @param {string} raw */
function parseNumber(raw) {
  const cleaned = raw.replace(/[,，\s¥￥円]/g, '').replace(/^△|^▲/, '-')
  if (cleaned === '') return null
  const n = Number(cleaned)
  return Number.isFinite(n) ? n : NaN
}

const TRUE_WORDS = new Set(['true', '1', 'yes', 'y', 'はい', '○', '〇', '有', 'あり', 'ns', 'noshow'])
const FALSE_WORDS = new Set(['false', '0', 'no', 'n', 'いいえ', '×', '無', 'なし', ''])

/**
 * 1つの値を型に合わせて直す。直せなければ Error を投げる（値そのものはメッセージに入れない — 個人情報が混ざらないように）
 * @param {unknown} value
 * @param {FieldDef} def
 */
function coerce(value, def) {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') {
    // 対応表の map・value で書いた値（数・真偽値・null）
    return value
  }
  const text = value.trim()
  if (text === '') return null
  switch (def.type) {
    case 'date': {
      const d = parseDate(text)
      if (!d) throw new Error('日付として読めません')
      return d
    }
    case 'dateTime': {
      const t = Date.parse(text.replace(/\//g, '-').replace(' ', 'T'))
      if (Number.isNaN(t)) throw new Error('日時として読めません')
      return new Date(t).toISOString()
    }
    case 'int':
    case 'number': {
      const n = parseNumber(text)
      if (n === null) return null
      if (Number.isNaN(n)) throw new Error('数として読めません')
      if (def.type === 'int' && !Number.isInteger(n)) throw new Error('整数ではありません')
      return n
    }
    case 'bool': {
      const lower = text.toLowerCase()
      if (TRUE_WORDS.has(lower)) return true
      if (FALSE_WORDS.has(lower)) return false
      throw new Error('はい・いいえとして読めません')
    }
    default:
      return text
  }
}

/**
 * @param {ColumnSpec} spec
 * @param {string[]} cells
 * @param {string[]} headers
 * @param {boolean} [preserveMissing]
 * @param {boolean} [isSegment]
 * @param {boolean} [required]
 */
function pick(spec, cells, headers, preserveMissing = false, required = false, isSegment = false) {
  /** @param {string} col @returns {string | undefined} */
  const cell = (col) => cells[columnIndex(col, headers)]
  if (typeof spec === 'string') return cell(spec)
  if ('value' in spec) return spec.value
  if ('concat' in spec) {
    // つなぐ元の列が行に残っていないと、一部だけの値を送ってしまう。既存値を残す取り込みでは送らない
    if (preserveMissing && !required && spec.concat.some((c) => cell(c) === undefined)) return undefined
    const parts = spec.concat.map((c) => (cell(c) ?? '').trim()).filter((p) => p !== '')
    return parts.join(spec.separator ?? '-')
  }
  if ('sum' in spec) {
    let total = 0
    let any = false
    let anyPresent = false
    for (const c of spec.sum) {
      const rawCell = cell(c)
      if (rawCell !== undefined) anyPresent = true
      const n = parseNumber(rawCell ?? '')
      if (n === null) continue
      if (Number.isNaN(n)) throw new Error(`「${c}」が数として読めません`)
      total += n
      any = true
    }
    // 足す列がどれも行に無いときは「送らない」。空欄として null を送ると既存の売上を消す
    if (!anyPresent && preserveMissing) return undefined
    return any ? String(total) : ''
  }
  const rawCell = cell(spec.column)
  if (isSegment && !rawCell?.trim()) return null
  if (rawCell === undefined && preserveMissing) return undefined
  const raw = (rawCell ?? '').trim()
  if (spec.map) {
    if (Object.prototype.hasOwnProperty.call(spec.map, raw)) return spec.map[raw]
    if (isSegment) return null
    if ('default' in spec) return spec.default
    throw new Error(`対応表（map）に無い値です（列「${spec.column}」）`)
  }
  if (raw === '' && 'default' in spec) return spec.default
  return raw
}

/**
 * @typedef {{ column: string, equals?: string[], empty?: boolean }} SkipRule
 * 行を飛ばす条件（「仮予約」「ウェイティング」など送らない行）
 */

/**
 * CSV の行を送る形に直す
 * @param {{ headers: string[], records: { cells: string[], line: number }[] }} table
 * @param {Record<string, ColumnSpec>} columns
 * @param {Record<string, FieldDef>} fields
 * @param {SkipRule[]} [skip]
 * @param {boolean} [omitMissingOptional] 行が列より短く終わった任意項目を送らない（既存値を残す取り込みだけ true）
 */
export function convertRows(table, columns, fields, skip = [], omitMissingOptional = false) {
  /** @type {Record<string, unknown>[]} */
  const rows = []
  /** @type {{ line: number, field: string, reason: string }[]} */
  const errors = []
  let skipped = 0
  for (const record of table.records) {
    const skipThis = skip.some((rule) => {
      const v = (record.cells[columnIndex(rule.column, table.headers)] ?? '').trim()
      if (rule.empty && v === '') return true
      return Boolean(rule.equals?.includes(v))
    })
    if (skipThis) {
      skipped++
      continue
    }
    /** @type {Record<string, unknown>} */
    const row = {}
    let ok = true
    for (const [target, spec] of Object.entries(columns)) {
      const def = fields[target]
      if (!def) continue
      try {
        let picked = pick(spec, record.cells, table.headers, omitMissingOptional, def.required, target === 'segment')
        if (picked === undefined) {
          if (def.required) throw new Error('値がありません')
          // 行が列より短く終わった任意項目は、既存値を残す取り込みだけ「送らない」。
          // それ以外は従来どおり空欄として送り、必須キーや対応表の検証を変えない
          if (omitMissingOptional) continue
          picked = ''
        }
        const value = coerce(picked, def)
        if (value === null) {
          if (def.required) throw new Error('値がありません')
          if (def.nullable) row[target] = null
          continue
        }
        if (def.enum && !def.enum.includes(/** @type {string} */ (value))) throw new Error(`${def.enum.join('・')} のどれかにしてください`)
        if (typeof value === 'number') {
          if (def.min !== undefined && value < def.min) throw new Error(`${def.min} 以上にしてください`)
          if (def.max !== undefined && value > def.max) throw new Error(`${def.max} 以下にしてください`)
        }
        if (typeof value === 'string' && def.maxLength !== undefined && value.length > def.maxLength) {
          throw new Error(`${def.maxLength} 文字までです`)
        }
        row[target] = value
      } catch (error) {
        ok = false
        errors.push({ line: record.line, field: target, reason: error instanceof Error ? error.message : String(error) })
      }
    }
    if (ok && fields.segment && row.segment !== 'GROUP' && (row.groupType || row.groupCode)) {
      ok = false
      errors.push({ line: record.line, field: 'segment', reason: '団体種別・団体コードがある場合は団体を指定してください' })
    }
    if (ok) rows.push(row)
  }
  return { rows, errors, skipped }
}
