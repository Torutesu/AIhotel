// @ts-check
// 二重起動を防ぐ（タスクスケジューラと手動の実行が重なったとき）。止まったまま残ったロックは、古ければ取り直す
import { randomUUID } from 'node:crypto'
import { mkdir, open, readFile, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'

// open('wx') でファイルができてから中身を書き終えるまでの短い間を、壊れたロックと取り違えないための猶予
const BIRTH_GRACE_MS = 2_000

/** @param {number} pid */
function isRunning(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM'
  }
}

/**
 * @param {string} path
 * @param {number} staleMs
 */
async function isStaleLock(path, staleMs) {
  try {
    const info = JSON.parse(await readFile(path, 'utf8'))
    const age = Date.now() - Date.parse(info.at)
    return !isRunning(Number(info.pid)) || age > staleMs
  } catch {
    // 中身を書き終える前のファイルは壊れたロックではないので、ごく短い間だけ待つ。
    // それより古い読めないファイルは、書き込み途中で止まったものとして取り直す
    try {
      const info = await stat(path)
      return Date.now() - info.mtimeMs > BIRTH_GRACE_MS
    } catch {
      return false
    }
  }
}

/**
 * 古いロックを脇へ動かす。rename が成功した1つだけが取り直しを続け、
 * 同時に走った別の実行が新しく作ったロックを消さないようにする
 * @param {string} path
 */
async function moveStaleLockAside(path) {
  const aside = `${path}.${randomUUID()}.stale`
  try {
    await rename(path, aside)
  } catch {
    return false
  }
  await rm(aside, { force: true })
  return true
}

/**
 * @param {string} path
 * @param {{ staleMs?: number }} [opts]
 * @returns {Promise<(() => Promise<void>) | null>} 取れなければ null
 */
export async function acquireLock(path, opts = {}) {
  await mkdir(dirname(path), { recursive: true })
  const staleMs = opts.staleMs ?? 6 * 3600_000
  const token = randomUUID()
  const body = JSON.stringify({ pid: process.pid, at: new Date().toISOString(), token })
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const handle = await open(path, 'wx')
      try {
        await handle.writeFile(body)
      } finally {
        await handle.close()
      }
      return async () => {
        try {
          const current = JSON.parse(await readFile(path, 'utf8'))
          // 長時間の実行からロックを取り直したあとでも、古い実行が新しい実行のロックを消さないようにする
          if (current.token === token) await rm(path, { force: true })
        } catch {
          // 取り直しで移動済み、または解放済み
        }
      }
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error
      if (!(await isStaleLock(path, staleMs))) return null
      await moveStaleLockAside(path)
    }
  }
  return null
}
