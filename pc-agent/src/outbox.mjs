// @ts-check
// 送れなかったデータを、暗号化して PC にためる（台風などで回線が最大1週間止まる — #144。最大14日）。
// 次の実行で古い順に送り直す。期限を過ぎたものは消す（連携規約 第9条: 端末にデータを残さない）。
// 鍵は連携キーから作る（連携キーは Windows の資格情報マネージャーにあり、ファイルだけでは読めない）
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile, rename } from 'node:fs/promises'
import { join } from 'node:path'

/** @param {string} integrationKey */
function outboxKey(integrationKey) {
  return createHash('sha256').update(`revst-outbox-v1:${integrationKey}`).digest()
}

/**
 * @typedef {{ kind: string, path: string, body: Record<string, unknown>, rowCount: number, note: string, createdAt: string }} OutboxEntry
 */

/**
 * @param {string} dir
 * @param {string} integrationKey
 */
export function createOutbox(dir, integrationKey) {
  const key = outboxKey(integrationKey)
  // 同じミリ秒にためたものも、ためた順に送り直すための通し番号（ファイル名の並びで順番を決める）
  let seq = 0

  /** @param {OutboxEntry} entry */
  async function put(entry) {
    await mkdir(dir, { recursive: true })
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', key, iv)
    const data = Buffer.concat([cipher.update(JSON.stringify(entry), 'utf8'), cipher.final()])
    const file = `${entry.createdAt.replace(/[:.]/g, '-')}_${String(seq++).padStart(6, '0')}_${randomBytes(4).toString('hex')}.bin`
    const tmp = join(dir, `${file}.tmp`)
    await writeFile(tmp, Buffer.concat([Buffer.from('RVO1'), iv, cipher.getAuthTag(), data]))
    await rename(tmp, join(dir, file))
    return file
  }

  /** @returns {Promise<string[]>} 古い順 */
  async function list() {
    try {
      return (await readdir(dir)).filter((f) => f.endsWith('.bin')).sort()
    } catch {
      return []
    }
  }

  /** @param {string} file @returns {Promise<OutboxEntry>} */
  async function read(file) {
    const buf = await readFile(join(dir, file))
    if (buf.subarray(0, 4).toString() !== 'RVO1') throw new Error('ためたデータの形式が違います')
    const decipher = createDecipheriv('aes-256-gcm', key, buf.subarray(4, 16))
    decipher.setAuthTag(buf.subarray(16, 32))
    const plain = Buffer.concat([decipher.update(buf.subarray(32)), decipher.final()])
    return JSON.parse(plain.toString('utf8'))
  }

  /** @returns {Promise<string[]>} 消した書きかけファイル */
  async function cleanTemporary() {
    try {
      const files = (await readdir(dir)).filter((f) => f.endsWith('.bin.tmp'))
      await Promise.all(files.map((f) => rm(join(dir, f), { force: true })))
      return files
    } catch {
      return []
    }
  }

  /** @param {string} file */
  async function remove(file) {
    await rm(join(dir, file), { force: true })
  }

  return { put, list, read, remove, cleanTemporary }
}

/**
 * ファイル名の日時から作った時刻（期限切れの判定）
 * @param {string} file
 */
export function createdAtOf(file) {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z_/.exec(file)
  return m ? new Date(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : null
}
