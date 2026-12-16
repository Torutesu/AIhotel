import { describe, expect, it } from 'vitest'
import request from 'supertest'
import { app } from './app.js'

describe('API のセキュリティヘッダ', () => {
  it('API応答をブラウザや中継キャッシュに残さない', async () => {
    const res = await request(app).get('/api/v1/dashboard')
    expect(res.status).toBe(401)
    expect(res.headers['cache-control']).toBe('no-store')
  })
})
