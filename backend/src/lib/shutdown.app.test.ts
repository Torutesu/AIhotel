import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'
import { app } from '../app.js'
import { createGracefulShutdown, resetDrainingForTest } from './shutdown.js'

// 停止処理中の振る舞い（#139）。DB を見る前に返すので、DB なしで確かめられる

describe('停止処理中の /readyz と keep-alive (#139)', () => {
  afterEach(() => resetDrainingForTest())

  it('停止処理に入ると /readyz は 503、応答には Connection: close が付く。/livez は 200 のまま', async () => {
    const server = { close: () => {}, closeIdleConnections: () => {} } as never
    createGracefulShutdown({
      server,
      timeoutMs: 60_000,
      delayMs: 60_000,
      onClosed: async () => {},
      exit: () => {},
      log: { info: () => {}, warn: () => {}, error: () => {} },
    })('SIGTERM')

    const ready = await request(app).get('/readyz')
    expect(ready.status).toBe(503)
    expect(ready.body).toMatchObject({ success: false, data: { status: 'draining' } })
    expect(ready.headers.connection).toBe('close')

    const live = await request(app).get('/livez')
    expect(live.status).toBe(200)
    expect(live.headers.connection).toBe('close')
  })
})
