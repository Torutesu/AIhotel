import { describe, it, expect, vi } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { randomUUID } from 'node:crypto'
import { storage } from './storage.js'

describe('ローカルディスク保存', () => {
  it('put は完成した一時ファイルを最終キーへ rename し、書きかけのファイルを保存キーの一覧に混ぜない', async () => {
    const key = `reports/h1/atomic-${randomUUID()}`
    const finalPath = path.resolve(process.cwd(), 'storage', key)
    const writeSpy = vi.spyOn(fs, 'writeFile')
    const renameSpy = vi.spyOn(fs, 'rename')
    try {
      await storage.put(key, Buffer.from('complete'), 'application/octet-stream')

      expect(writeSpy).toHaveBeenCalled()
      const temporaryPath = String(writeSpy.mock.calls[0][0])
      expect(temporaryPath).not.toBe(finalPath)
      expect(temporaryPath.startsWith(`${path.dirname(finalPath)}${path.sep}`)).toBe(false)
      expect(temporaryPath.startsWith(`${path.resolve(process.cwd(), 'storage', '.tmp')}${path.sep}`)).toBe(true)
      expect(renameSpy).toHaveBeenCalledWith(temporaryPath, finalPath)
      expect((await fs.readFile(finalPath)).toString()).toBe('complete')
    } finally {
      writeSpy.mockRestore()
      renameSpy.mockRestore()
      await fs.rm(path.resolve(process.cwd(), 'storage', 'reports'), { recursive: true, force: true })
      await fs.rm(path.resolve(process.cwd(), 'storage', '.tmp'), { recursive: true, force: true })
    }
  })
})
