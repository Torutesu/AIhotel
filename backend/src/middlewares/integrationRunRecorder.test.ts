import { describe, it, expect } from 'vitest'
import { summarizeResponseBody } from './integrationRunRecorder.js'

describe('summarizeResponseBody（受信の記録に残す要約 — #141）', () => {
  it('成功はメッセージだけ', () => {
    expect(summarizeResponseBody({ success: true, data: { total: 3 }, message: '3行を取り込みました' })).toBe('3行を取り込みました')
  })

  it('失敗はエラーと、行ごとのエラーを3件まで', () => {
    const summary = summarizeResponseBody({
      success: false,
      error: 'バリデーションエラー',
      errors: [1, 2, 3, 4, 5].map((i) => ({ field: `rows.${i}.date`, message: '存在しない日付です' })),
    })
    expect(summary).toBe(
      'バリデーションエラー：rows.1.date: 存在しない日付です / rows.2.date: 存在しない日付です / rows.3.date: 存在しない日付です：ほか2件'
    )
  })

  it('形の分からない本文は null', () => {
    expect(summarizeResponseBody(null)).toBeNull()
    expect(summarizeResponseBody('text')).toBeNull()
    expect(summarizeResponseBody({ success: true })).toBeNull()
  })
})
