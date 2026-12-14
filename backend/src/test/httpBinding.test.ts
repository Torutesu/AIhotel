import express from 'express'
import request from 'supertest'
import { expect, it } from 'vitest'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

it('Supertestの待受と接続先のアドレスファミリーを揃える', async () => {
  const app = express()
  app.get('/probe', (_req, res) => res.json({ source: 'test-server' }))
  const probe = request(app).get('/probe')
  const server = (probe as unknown as { app: Server }).app
  const listening = new Promise<AddressInfo>((resolve, reject) => {
    server.once('error', reject)
    server.once('listening', () => {
      const address = server.address()
      if (!address || typeof address === 'string') reject(new Error('TCPサーバーではありません'))
      else resolve(address)
    })
  })
  // 応答まで受けてSupertestにサーバーを閉じさせてから検証する。
  const [response, address] = await Promise.all([probe, listening])
  expect(new URL(probe.url).hostname).toBe(address.family === 'IPv6' ? '[::1]' : '127.0.0.1')
  expect(response.status).toBe(200)
  expect(response.body).toEqual({ source: 'test-server' })
})


it('同じポートの別IPv4サーバーへリクエストを漏らさない', async () => {
  let neighborRequests = 0
  const neighbor = createServer((_req, res) => {
    neighborRequests++
    res.end('neighbor')
  })
  const target = createServer((_req, res) => res.end('target'))
  await new Promise<void>(resolve => neighbor.listen(0, '127.0.0.1', resolve))
  const address = neighbor.address()
  if (!address || typeof address === 'string') throw new Error('TCPサーバーではありません')
  try {
    await new Promise<void>((resolve, reject) => {
      target.once('error', reject)
      target.listen({ port: address.port, host: '::1', ipv6Only: true }, resolve)
    })
    const response = await request(target).get('/probe')
    expect(response.status).toBe(200)
    expect(response.text).toBe('target')
    expect(neighborRequests).toBe(0)
    // 起動済みIPv4サーバーへのアクセスも維持する。
    expect((await request(neighbor).get('/probe')).text).toBe('neighbor')
    expect(neighborRequests).toBe(1)
  } finally {
    target.closeAllConnections()
    neighbor.closeAllConnections()
    await Promise.all([target, neighbor].map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  }
})
