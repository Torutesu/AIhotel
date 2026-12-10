// @ts-check
// 実行のログ（要件書 III 3.5「実行ログは最低1年」）。1日1ファイル（JSON 1行ずつ）。予約の中身・個人情報は書かない
import { appendFileSync, mkdirSync } from 'node:fs'
import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { todayJst, addDays } from './dates.mjs'

/**
 * @param {string} dir
 * @param {{ quiet?: boolean }} [opts]
 */
export function createLogger(dir, opts = {}) {
  mkdirSync(dir, { recursive: true })
  /** @param {'info' | 'warn' | 'error'} level @param {string} message @param {Record<string, unknown>} [extra] */
  function write(level, message, extra) {
    const at = new Date().toISOString()
    appendFileSync(join(dir, `agent-${todayJst()}.log`), `${JSON.stringify({ at, level, message, ...extra })}\n`, 'utf8')
    if (!opts.quiet) {
      const line = `[${level}] ${message}`
      if (level === 'error') console.error(line)
      else console.log(line)
    }
  }
  return {
    /** @param {string} m @param {Record<string, unknown>} [e] */
    info: (m, e) => write('info', m, e),
    /** @param {string} m @param {Record<string, unknown>} [e] */
    warn: (m, e) => write('warn', m, e),
    /** @param {string} m @param {Record<string, unknown>} [e] */
    error: (m, e) => write('error', m, e),
  }
}

/** @typedef {ReturnType<typeof createLogger>} Logger */

/**
 * 保持日数を過ぎたログを消す
 * @param {string} dir @param {number} retentionDays
 */
export async function pruneLogs(dir, retentionDays) {
  const cutoff = addDays(todayJst(), -retentionDays)
  let removed = 0
  for (const file of await readdir(dir).catch(() => /** @type {string[]} */ ([]))) {
    const m = /^agent-(\d{4}-\d{2}-\d{2})\.log$/.exec(file)
    if (m && m[1] < cutoff) {
      await rm(join(dir, file), { force: true })
      removed++
    }
  }
  return removed
}
