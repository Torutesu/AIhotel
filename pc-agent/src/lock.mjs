// @ts-check
// 二重起動を防ぐ（タスクスケジューラと手動の実行が重なったとき）。止まったまま残ったロックは、古ければ取り直す
import { mkdir, open, readFile, rm } from 'node:fs/promises'
import { dirname } from 'node:path'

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
 * @param {{ staleMs?: number }} [opts]
 * @returns {Promise<(() => Promise<void>) | null>} 取れなければ null
 */
export async function acquireLock(path, opts = {}) {
  await mkdir(dirname(path), { recursive: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const handle = await open(path, 'wx')
      await handle.writeFile(JSON.stringify({ pid: process.pid, at: new Date().toISOString() }))
      await handle.close()
      return async () => {
        await rm(path, { force: true })
      }
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== 'EEXIST') throw error
      let stale = true
      try {
        const info = JSON.parse(await readFile(path, 'utf8'))
        const age = Date.now() - Date.parse(info.at)
        stale = !isRunning(Number(info.pid)) || age > (opts.staleMs ?? 6 * 3600_000)
      } catch {
        stale = true
      }
      if (!stale) return null
      await rm(path, { force: true })
    }
  }
  return null
}
