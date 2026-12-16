import { describe, it, expect, vi } from 'vitest'
import { promises as fs } from 'fs'
import path from 'path'
import { randomUUID } from 'node:crypto'
import { GetObjectCommand, HeadObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3'
import { S3CompatibleStorage, buildS3ClientConfig, storage } from './storage.js'

// S3 互換の保存（#21）。実際の S3 には繋がず、送るコマンドの中身を確かめる

function fakeClient(handler: (command: unknown) => unknown) {
  return { send: vi.fn(async (command: unknown) => handler(command)) }
}

describe('ローカルディスク保存', () => {
  it('put は完成した一時ファイルを最終キーへ rename し、書きかけのファイルを読めないようにする', async () => {
    const key = `test/atomic-${randomUUID()}`
    const finalPath = path.resolve(process.cwd(), 'storage', key)
    const writeSpy = vi.spyOn(fs, 'writeFile')
    const renameSpy = vi.spyOn(fs, 'rename')
    try {
      await storage.put(key, Buffer.from('complete'), 'application/octet-stream')

      expect(writeSpy).toHaveBeenCalled()
      const temporaryPath = String(writeSpy.mock.calls[0][0])
      expect(temporaryPath).not.toBe(finalPath)
      expect(renameSpy).toHaveBeenCalledWith(temporaryPath, finalPath)
      expect((await fs.readFile(finalPath)).toString()).toBe('complete')
    } finally {
      writeSpy.mockRestore()
      renameSpy.mockRestore()
      await fs.rm(path.dirname(finalPath), { recursive: true, force: true })
    }
  })
})

describe('S3CompatibleStorage (#21)', () => {
  it('put はバケット・接頭辞付きのキー・Content-Type を送る', async () => {
    const client = fakeClient(() => ({}))
    const storage = new S3CompatibleStorage(client as never, 'bucket-a', 'prod/')
    await storage.put('reports/h1/2026-9.pdf', Buffer.from('x'), 'application/pdf')
    const command = client.send.mock.calls[0][0] as PutObjectCommand
    expect(command).toBeInstanceOf(PutObjectCommand)
    expect(command.input).toMatchObject({ Bucket: 'bucket-a', Key: 'prod/reports/h1/2026-9.pdf', ContentType: 'application/pdf' })
  })

  it('get は本文をバッファで返す', async () => {
    const client = fakeClient(() => ({ Body: { transformToByteArray: async () => new Uint8Array([104, 105]) } }))
    const storage = new S3CompatibleStorage(client as never, 'bucket-a')
    expect((await storage.get('a/b')).toString()).toBe('hi')
    expect(client.send.mock.calls[0][0]).toBeInstanceOf(GetObjectCommand)
  })

  it('exists は 404 なら false、それ以外のエラーは投げる', async () => {
    const notFound = Object.assign(new Error('NotFound'), { $metadata: { httpStatusCode: 404 } })
    const forbidden = Object.assign(new Error('Forbidden'), { $metadata: { httpStatusCode: 403 } })
    const storage = (err?: Error) =>
      new S3CompatibleStorage(fakeClient(() => { if (err) throw err; return {} }) as never, 'b')
    const ok = fakeClient(() => ({}))
    expect(await new S3CompatibleStorage(ok as never, 'b').exists('a')).toBe(true)
    expect(ok.send.mock.calls[0][0]).toBeInstanceOf(HeadObjectCommand)
    expect(await storage(notFound).exists('a')).toBe(false)
    await expect(storage(forbidden).exists('a')).rejects.toThrow('Forbidden')
  })

  it('親ディレクトリの参照や先頭のスラッシュを含むキーは拒否する', async () => {
    const client = fakeClient(() => ({}))
    const storage = new S3CompatibleStorage(client as never, 'b')
    await expect(storage.put('../x', Buffer.from(''), 'text/plain')).rejects.toThrow('不正なストレージキー')
    await expect(storage.put('/x', Buffer.from(''), 'text/plain')).rejects.toThrow('不正なストレージキー')
    expect(client.send).not.toHaveBeenCalled()
  })
})

describe('buildS3ClientConfig (#139)', () => {
  it('アクセスキーが無ければ credentials を渡さず、SDK の既定の認証情報（ECS のタスクロール）に任せる', () => {
    const cfg = buildS3ClientConfig({ region: 'ap-northeast-1', forcePathStyle: false })
    expect(cfg).not.toHaveProperty('credentials')
    expect(cfg).not.toHaveProperty('endpoint')
    expect(cfg.region).toBe('ap-northeast-1')
  })

  it('アクセスキーがあれば credentials に入れる（R2・MinIO など）', () => {
    const cfg = buildS3ClientConfig({
      endpoint: 'https://example.r2.cloudflarestorage.com',
      forcePathStyle: true,
      accessKeyId: 'AKID',
      secretAccessKey: 'SECRET',
    })
    expect(cfg.credentials).toEqual({ accessKeyId: 'AKID', secretAccessKey: 'SECRET' })
    expect(cfg.endpoint).toBe('https://example.r2.cloudflarestorage.com')
    // エンドポイントを指定してリージョンを省いたときは auto
    expect(cfg.region).toBe('auto')
    expect(cfg.forcePathStyle).toBe(true)
  })

  it('片方のキーだけでは credentials を作らない（config 側で起動時に弾く）', () => {
    expect(buildS3ClientConfig({ region: 'ap-northeast-1', forcePathStyle: false, accessKeyId: 'AKID' })).not.toHaveProperty(
      'credentials'
    )
  })
})
