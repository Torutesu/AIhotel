import { createServer, request } from 'node:http'
import { describe, expect, it } from 'vitest'
import { app } from '../app.js'

// 大きい本文を送信中にサーバーが早期拒否すると、Superagent は応答より先に
// write ECONNRESET/EPIPE を報告することがある。本文を送らずヘッダーだけ送り、
// 認証が本文の受信・JSON解析より先に完了することを直接検証する。
describe('連携APIの本文受信前の認証拒否', () => {
  it.each([undefined, 'Invalid test-format'])('認証ヘッダー %s を本文待ちせず401にする', async authorization => {
    const server = createServer(app)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('テスト用HTTPサーバーの起動失敗')
    try {
      const result = await new Promise<{ status: number | undefined; body: string }>((resolve, reject) => {
        const req = request({
          host: '127.0.0.1', port: address.port,
          path: '/api/v1/integrations/imports/reservations', method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': 1_500_000,
            ...(authorization ? { Authorization: authorization } : {}),
          },
        }, res => {
          let body = ''
          res.setEncoding('utf8')
          res.on('data', chunk => { body += chunk })
          res.on('error', reject)
          res.on('end', () => {
            resolve({ status: res.statusCode, body })
            req.destroy()
          })
        })
        req.on('error', reject)
        req.setTimeout(2000, () => req.destroy(new Error('本文の受信前に認証エラーが返らない')))
        req.flushHeaders()
      })
      expect(result.status).toBe(401)
      expect(JSON.parse(result.body)).toEqual({
        success: false,
        error: authorization ? '無効な認証形式です' : '連携キーが必要です',
      })
    } finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})
