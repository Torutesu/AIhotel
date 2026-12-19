// @ts-check
// CSV の読み込み。TAP の出力は Shift_JIS（CP932）のことが多いので、文字コードを指定・自動判定できるようにする。
// 依存を増やさないため、RFC 4180 の範囲（"" で囲む・"" の二重化・CRLF）を自前で読む

/** @typedef {'utf-8' | 'shift_jis' | 'auto'} CsvEncoding */

/**
 * バイト列を文字列にする。auto は BOM・UTF-8 として正しいかで判定し、正しくなければ Shift_JIS（CP932）として読む
 * @param {Uint8Array} bytes
 * @param {CsvEncoding} encoding
 * @returns {{ text: string, encoding: 'utf-8' | 'shift_jis' }}
 */
export function decodeBytes(bytes, encoding = 'auto') {
  const hasBom = bytes.length >= 3 && bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  if (encoding === 'utf-8' || (encoding === 'auto' && hasBom)) {
    return { text: new TextDecoder('utf-8').decode(hasBom ? bytes.subarray(3) : bytes), encoding: 'utf-8' }
  }
  if (encoding === 'auto') {
    try {
      return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), encoding: 'utf-8' }
    } catch {
      // UTF-8 として不正 → Shift_JIS とみなす
    }
  }
  return { text: new TextDecoder('shift_jis').decode(bytes), encoding: 'shift_jis' }
}

/**
 * CSV の文字列を行 × 列にする。空行は飛ばす
 * @param {string} text
 * @param {string} delimiter
 * @returns {{ cells: string[], line: number }[]} line は元のファイルの行番号（1始まり。エラーの表示に使う）
 */
export function parseCsv(text, delimiter = ',') {
  /** @type {{ cells: string[], line: number }[]} */
  const rows = []
  let cells = /** @type {string[]} */ ([])
  let field = ''
  let quoted = false
  let line = 1
  let rowLine = 1
  let fieldStarted = false
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"'
          i++
        } else {
          quoted = false
        }
      } else {
        if (ch === '\n') line++
        field += ch
      }
      continue
    }
    if (ch === '"' && !fieldStarted) {
      quoted = true
      fieldStarted = true
    } else if (ch === delimiter) {
      cells.push(field)
      field = ''
      fieldStarted = false
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++
      cells.push(field)
      if (cells.some((c) => c.trim() !== '')) rows.push({ cells, line: rowLine })
      cells = []
      field = ''
      fieldStarted = false
      line++
      rowLine = line
    } else {
      field += ch
      fieldStarted = true
    }
  }
  if (quoted) throw new Error(`CSV の ${rowLine} 行目で " が閉じていません`)
  if (field !== '' || cells.length > 0) {
    cells.push(field)
    if (cells.some((c) => c.trim() !== '')) rows.push({ cells, line: rowLine })
  }
  return rows
}

/**
 * 見出し行で表にする。headerRow は空行も数えたファイルの行番号（1始まり）、0 なら見出し無し（列は #1, #2 … で指す）
 * @param {{ cells: string[], line: number }[]} rows
 * @param {number} headerRow
 */
export function toTable(rows, headerRow = 1) {
  if (headerRow <= 0) {
    const width = Math.max(0, ...rows.map((r) => r.cells.length))
    return { headers: Array.from({ length: width }, (_, i) => `#${i + 1}`), records: rows }
  }
  const header = rows.find((r) => r.line === headerRow)
  if (!header) throw new Error(`見出しの行（${headerRow} 行目）がありません`)
  return { headers: header.cells.map((h) => h.trim()), records: rows.filter((r) => r.line > headerRow) }
}
