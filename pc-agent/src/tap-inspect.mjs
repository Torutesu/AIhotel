// Structural summary for a new TAP report. Never echo cell contents, paths or sales values.
import { decodeBytes, parseCsv } from './csv.mjs'
import { isPiiHeader } from './pii.mjs'
import { parseDate } from './dates.mjs'

/** @param {string} text */
function dateLabel(text) {
  const label = text.replace(/[（(][日月火水木金土][）)]$/, '').trim()
  if (parseDate(label)) return true
  return /^(?:(?:0?[1-9]|1[0-2])(?:月|\/)(?:0?[1-9]|[12]\d|3[01])日?|(?:0?[1-9]|[12]\d|3[01])日)$/.test(label)
}

/** @param {Uint8Array} bytes */
export function tapStructure(bytes) {
  const { encoding, text } = decodeBytes(bytes)
  if (!text.trim() || /[\u0000\uFFFD]/.test(text)) throw Error('帳票の文字コードと内容を確認してください')
  const delimiter = text.includes('\t') && text.split('\t').length > text.split(',').length ? '\t' : ','
  const rows = parseCsv(text, delimiter)
  if (!rows.length) throw Error('空の帳票です')
  let maxColumns = 0, across = 0, totalRows = 0, subtotalRows = 0
  const down = new Map()
  const labels = ['宿泊日', '日付', '年月日', '経路', '経路名', '経路コード', '室数', '人数', '人員', '売上', '金額', '構成比', '合計', '総合計', '小計']
  const found = new Set()
  let possiblePii = false
  for (const { cells } of rows) {
    maxColumns = Math.max(maxColumns, cells.length)
    let dated = 0, total = false, subtotal = false, hasNumber = false
    cells.forEach((raw, index) => {
      const cell = raw.normalize('NFKC').trim()
      if (labels.includes(cell)) found.add(cell)
      if (isPiiHeader(cell)) possiblePii = true
      if (/^(総合計|総計|合計|計)$/.test(cell)) total = true
      if (cell === '小計') subtotal = true
      if (/^-?[0-9,]+$/.test(cell)) hasNumber = true
      if (dateLabel(cell)) {
        dated++
        down.set(index, (down.get(index) ?? 0) + 1)
      }
    })
    across = Math.max(across, dated)
    if (hasNumber && total) totalRows++
    if (hasNumber && subtotal) subtotalRows++
  }
  const vertical = Math.max(0, ...down.values())
  const orientation = across >= 2 && vertical < 2 ? '横' : vertical >= 2 && across < 2 ? '縦' : '要確認'
  return {
    encoding, delimiter: delimiter === ',' ? 'カンマ' : 'タブ', rows: rows.length, maxColumns,
    dateDirectionCandidate: orientation, dateLabelsAcross: across, dateLabelsDown: vertical,
    totalRowCandidates: totalRows, subtotalRowCandidates: subtotalRows, recognizedLabels: [...found], possiblePii,
  }
}
