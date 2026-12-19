import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { PROXY_SECRET_HEADER, requireProxySecret } from './proxySecret.js'

const SECRET = 'proxy-secret-for-tests-0123456789abcdef'

function appWithSecret(secret: string | undefined) {
  const app = express()
  app.use('/api/v1', requireProxySecret(secret))
  app.get('/api/v1/auth/me', (_req, res) => res.json({ success: true }))
  app.get('/api/v1/integrations/status', (_req, res) => res.json({ success: true }))
  app.post('/api/v1/operations-usage/report', (_req, res) => res.json({ success: true }))
  app.all('/api/v1/operations-usage/:name', (_req, res) => res.sendStatus(200))
  return app
}

describe('requireProxySecret（R-2-3 — Next.js 中継と backend の共有秘密）', () => {
  it('未設定なら従来どおり通す', async () => {
    const res = await request(appWithSecret(undefined)).get('/api/v1/auth/me')
    expect(res.status).toBe(200)
  })

  it('設定時は正しいヘッダーだけを通し、無い・違うものは 404 にする', async () => {
    const app = appWithSecret(SECRET)
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(404)
    expect((await request(app).get('/api/v1/auth/me').set(PROXY_SECRET_HEADER, 'wrong')).status).toBe(404)
    expect((await request(app).get('/api/v1/auth/me').set(PROXY_SECRET_HEADER, SECRET)).status).toBe(200)
  })

  it('取得 PC が直接呼ぶ連携キー受け口は対象外にする', async () => {
    const res = await request(appWithSecret(SECRET)).get('/api/v1/integrations/status')
    expect(res.status).toBe(200)
  })

  it('運営計測の例外は署名検証する2つのPOSTだけ', async () => {
    const app = appWithSecret(SECRET)
    expect((await request(app).post('/api/v1/operations-usage/tenants')).status).toBe(200)
    expect((await request(app).get('/api/v1/operations-usage/report')).status).toBe(404)
    expect((await request(app).post('/api/v1/operations-usage/other')).status).toBe(404)
  })

  it('HMACで認証する運営計測の受け口は対象外にする', async () => {
    const res = await request(appWithSecret(SECRET)).post('/api/v1/operations-usage/report')
    expect(res.status).toBe(200)
  })
})
