// @ts-check
// PMS の業務日付の判定（要件書 III 3.2・3.4）。夜間バッチが終わる前に取ると、前日の実績が半端になる。
// 業務日付が「今日」に切り替わっていなければ、取得・送信をせずに中断（ABORTED）として報告する。
//
// 業務日付の読み方（どれか1つ）:
// - file: Codex が TAP の画面から読んだ業務日付を書いたファイル（例 work\business-date.txt）。中の日付を正規表現で取る
// - daily-data: 前日の実績の CSV に、前日（業務日付 − 1）の行があるか
// - none: 判定しない（人が CSV を出す運用のとき）
import { readFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { addDays, parseDate, todayJst } from './dates.mjs'

/**
 * @typedef {{ type: 'none' }
 *   | { type: 'file', path: string, expected?: 'today' | 'yesterday' }
 *   | { type: 'daily-data', expected?: 'today' | 'yesterday' }} BusinessDateSpec
 */

/**
 * 業務日付ファイルの場所。Windows の取得 PC では `C:\\...` と共有フォルダ `\\\\server\\share` を絶対パスとして扱う。
 * 読むときと送ったあとに消すときで同じ解釈にする（片方だけ相対パスへずらさない）
 * @param {string} path
 * @param {string} workDir
 */
export function businessDateFilePath(path, workDir) {
  const windowsAbsolute = /^[a-zA-Z]:[\\/]/.test(path) || path.startsWith('\\\\')
  return isAbsolute(path) || windowsAbsolute ? path : join(workDir, path)
}

/**
 * @param {BusinessDateSpec} spec
 * @param {{ workDir: string, now?: Date, latestDailyDate?: string | null }} ctx
 * @returns {Promise<{ ok: boolean, message: string, businessDate?: string | null }>}
 */
export async function checkBusinessDate(spec, ctx) {
  const today = todayJst(ctx.now)
  if (spec.type === 'none') return { ok: true, message: '業務日付は確かめない設定です' }
  const expected = spec.expected === 'yesterday' ? addDays(today, -1) : today

  if (spec.type === 'file') {
    const path = businessDateFilePath(spec.path, ctx.workDir)
    let text
    try {
      text = await readFile(path, 'utf8')
    } catch {
      return { ok: false, message: `業務日付のファイル（${spec.path}）がありません。TAP の画面から業務日付を読めていません`, businessDate: null }
    }
    const found = /\d{4}\s*[/\-.年]\s*\d{1,2}\s*[/\-.月]\s*\d{1,2}|\d{8}/.exec(text)
    const businessDate = found ? parseDate(found[0]) : null
    if (!businessDate) return { ok: false, message: '業務日付のファイルに日付がありません', businessDate: null }
    if (businessDate < expected) {
      return { ok: false, message: `PMS の業務日付が ${businessDate} のままです（${expected} になっていない）。夜間バッチが終わっていないため中断しました`, businessDate }
    }
    return { ok: true, message: `業務日付 ${businessDate}`, businessDate }
  }

  // daily-data: 実績の CSV の一番新しい日が「業務日付の前日」に届いているか
  const latest = ctx.latestDailyDate ?? null
  const need = addDays(expected, -1)
  if (!latest) return { ok: false, message: '前日の実績の CSV が無いか、日付が読めません。夜間バッチが終わっていない可能性があります', businessDate: null }
  if (latest < need) {
    return { ok: false, message: `前日の実績が ${latest} までしかありません（${need} が要る）。夜間バッチが終わっていないため中断しました`, businessDate: latest }
  }
  return { ok: true, message: `実績は ${latest} まで`, businessDate: addDays(latest, 1) }
}
