import http from 'http'
import type { AddressInfo } from 'net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createGracefulShutdown, isDraining, resetDrainingForTest } from './shutdown.js'

// グレースフルシャットダウン（#139）。実際の HTTP サーバーで、処理中のリクエストを切らないことを確かめる

const silentLog = { info: () => {}, warn: () => {}, error: () => {} }

function startServer(handlerDelayMs: number) {
  const server = http.createServer((_req, res) => {
    setTimeout(() => res.end('done'), handlerDelayMs)
  })
  return new Promise<{ server: http.Server; port: number }>((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as AddressInfo).port }))
  })
}

function get(port: number, agent?: http.Agent) {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    http
      .get({ host: '127.0.0.1', port, path: '/', agent }, (res) => {
        let body = ''
        res.on('data', (c) => (body += c))
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }))
      })
      .on('error', reject)
  })
}

describe('createGracefulShutdown (#139)', () => {
  afterEach(() => resetDrainingForTest())

  it('処理中のリクエストは最後まで返し、そのあと後始末をして終了コード 0', async () => {
    const { server, port } = await startServer(300)
    const exit = vi.fn()
    const onClosed = vi.fn(async () => {})
    const shutdown = createGracefulShutdown({ server, timeoutMs: 5000, delayMs: 0, onClosed, exit, log: silentLog })

    const inFlight = get(port)
    await new Promise((r) => setTimeout(r, 50))
    shutdown('SIGTERM')
    expect(isDraining()).toBe(true)

    await expect(inFlight).resolves.toEqual({ status: 200, body: 'done' })
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    expect(onClosed).toHaveBeenCalledOnce()
    // 受け付けをやめたあとの新しい接続は断られる
    await expect(get(port)).rejects.toThrow()
  })

  it('空いている keep-alive 接続が残っていても閉じ切って終わる', async () => {
    const { server, port } = await startServer(0)
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 })
    await get(port, agent)
    const exit = vi.fn()
    const shutdown = createGracefulShutdown({
      server,
      timeoutMs: 5000,
      delayMs: 0,
      onClosed: async () => {},
      exit,
      log: silentLog,
    })
    shutdown('SIGTERM')
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
    agent.destroy()
  })

  it('delayMs のあいだは受け付けを続け、時間内に終わらなければ終了コード 1', async () => {
    const { server, port } = await startServer(2000)
    const exit = vi.fn()
    const shutdown = createGracefulShutdown({
      server,
      timeoutMs: 400,
      delayMs: 200,
      onClosed: async () => {},
      exit,
      log: silentLog,
    })
    shutdown('SIGTERM')
    shutdown('SIGINT') // 2回目は無視する
    // 待っているあいだは新しいリクエストも受け付ける
    const accepted = get(port).catch(() => undefined)
    await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(1), { timeout: 2000 })
    expect(exit).toHaveBeenCalledTimes(1)
    server.closeAllConnections()
    await accepted
  })
})
