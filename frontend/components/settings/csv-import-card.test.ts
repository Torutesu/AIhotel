import { describe, expect, it } from 'vitest'

import { toCsvErrors } from './csv-import-card'

describe('toCsvErrors', () => {
  it('backend の入力行番号を、見出し込みのCSV行番号へ直す', () => {
    expect(toCsvErrors([{ field: 'rows.2.name', message: '「夏祭り」（2026-07-01〜）が 1 行目と重複しています' }])).toEqual([
      { line: 4, message: '「夏祭り」（2026-07-01〜）が 2 行目と重複しています' },
    ])
  })
})
