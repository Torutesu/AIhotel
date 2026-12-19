import { describe, it, expect, vi } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { LocalDiskStorage } from './storage.js'

describe('ローカルディスク保存', () => {
  it('put は完成した一時ファイルを最終キーへ rename し、書きかけのファイルを保存キーの一覧に混ぜない', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'revest-test-'))
    const storage = new LocalDiskStorage(dir)
    const key = `reports/h1/atomic-${randomUUID()}`
    const finalPath = path.resolve(dir, key)
    const writeSpy = vi.spyOn(fs, 'writeFile')
    const renameSpy = vi.spyOn(fs, 'rename')
    try {
      await storage.put(key, Buffer.from('complete'), 'application/octet-stream')

      expect(writeSpy).toHaveBeenCalled()
      const temporaryPath = String(writeSpy.mock.calls[0][0])
      expect(temporaryPath).not.toBe(finalPath)
      expect(temporaryPath.startsWith(`${path.dirname(finalPath)}${path.sep}`)).toBe(false)
      expect(temporaryPath.startsWith(`${path.resolve(dir, '.tmp')}${path.sep}`)).toBe(true)
      expect(renameSpy).toHaveBeenCalledWith(temporaryPath, finalPath)
      expect((await fs.readFile(finalPath)).toString()).toBe('complete')
    } finally {
      writeSpy.mockRestore()
      renameSpy.mockRestore()
      await fs.rm(dir, { recursive: true, force: true })
    }
  })

  it('put の前に、24時間を過ぎた一時ファイルだけを掃除する', async () => {
    const dir = await fs.mkdtemp(path.join(tmpdir(), 'revest-test-'))
    const storage = new LocalDiskStorage(dir)
    const temporaryDir = path.resolve(dir, '.tmp')
    const oldPath = path.join(temporaryDir, `123.${randomUUID()}`)
    const freshPath = path.join(temporaryDir, `456.${randomUUID()}`)
    await fs.mkdir(temporaryDir, { recursive: true })
    await fs.writeFile(oldPath, 'orphaned report')
    await fs.writeFile(freshPath, 'active report')
    const oldTime = new Date(Date.now() - 25 * 3600_000)
    const freshTime = new Date(Date.now() - 3600_000)
    await fs.utimes(oldPath, oldTime, oldTime)
    await fs.utimes(freshPath, freshTime, freshTime)
    try {
      await storage.put(`reports/h1/cleanup-${randomUUID()}`, Buffer.from('complete'), 'application/octet-stream')
      await expect(fs.access(oldPath)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(fs.access(freshPath)).resolves.toBeUndefined()
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
