// @ts-check
// 日付は日本時間（JST）の暦日で扱う。PC の時計の時差設定に左右されないよう、UTC に 9 時間足して日付を出す

const JST_OFFSET_MS = 9 * 60 * 60 * 1000
const DAY_MS = 86_400_000

/** @param {Date} [now] */
export function todayJst(now = new Date()) {
  return new Date(now.getTime() + JST_OFFSET_MS).toISOString().slice(0, 10)
}

/** @param {string} iso YYYY-MM-DD @param {number} days */
export function addDays(iso, days) {
  return new Date(Date.parse(`${iso}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10)
}

/** @param {string} a @param {string} b b − a（日） */
export function diffDays(a, b) {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS)
}

/** @param {number} y @param {number} m @param {number} d */
function iso(y, m, d) {
  const value = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`
  const date = new Date(`${value}T00:00:00Z`)
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : null
}

/**
 * 帳票によくある書き方の日付を YYYY-MM-DD にする。読めなければ null。
 * 2026/12/9・2026-12-09・20261209・2026年12月9日・2026/12/09 10:00 など。和暦は扱わない
 * @param {string} raw
 */
export function parseDate(raw) {
  const text = raw.trim()
  if (text === '') return null
  const compact = /^(\d{4})(\d{2})(\d{2})(?:\D.*)?$/.exec(text)
  if (compact) return iso(Number(compact[1]), Number(compact[2]), Number(compact[3]))
  const parts = /^(\d{4})\s*[/\-.年]\s*(\d{1,2})\s*[/\-.月]\s*(\d{1,2})\s*日?(?:[\sT].*)?$/.exec(text)
  if (parts) return iso(Number(parts[1]), Number(parts[2]), Number(parts[3]))
  return null
}
