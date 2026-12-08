import { execFileSync } from 'child_process'
import { fileURLToPath } from 'url'
import { describe, expect, it } from 'vitest'

// DB の接続情報を分けて受け取り、DATABASE_URL を組み立てる（#139）。
// コンテナの入口で動くスクリプト（docker/database-url.mjs）を、実際に node で起動して確かめる。
// 接続はしない（文字列を組み立てるだけ）

const script = fileURLToPath(new URL('../../../docker/database-url.mjs', import.meta.url))

function run(env: Record<string, string>): { status: number; stdout: string; stderr: string } {
  try {
    const stdout = execFileSync(process.execPath, [script], {
      env: { PATH: process.env.PATH ?? '', ...env },
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    return { status: 0, stdout, stderr: '' }
  } catch (error) {
    const e = error as { status: number; stdout: string; stderr: string }
    return { status: e.status, stdout: e.stdout, stderr: e.stderr }
  }
}

const base = { DB_HOST: 'db.internal.test', DB_USERNAME: 'app', DB_PASSWORD: 'pw', DB_NAME: 'hotel' }

describe('docker/database-url.mjs (#139)', () => {
  it('分けて渡された値から接続文字列を作る。ポートと ? 以降は既定値', () => {
    expect(run(base)).toEqual({
      status: 0,
      stdout: 'postgresql://app:pw@db.internal.test:5432/hotel?schema=public&sslmode=require',
      stderr: '',
    })
  })

  it('記号入りのパスワード（RDS が作るような値）を URL 用にエンコードし、元の値に戻せる', () => {
    const password = 'a:b@c/d?e#f%g&h=i j+k!$'
    const { status, stdout } = run({ ...base, DB_PASSWORD: password, DB_PORT: '6543', DB_URL_PARAMS: 'sslmode=require' })
    expect(status).toBe(0)
    const url = new URL(stdout)
    expect(decodeURIComponent(url.password)).toBe(password)
    expect(url.username).toBe('app')
    expect(url.hostname).toBe(base.DB_HOST)
    expect(url.port).toBe('6543')
    expect(url.pathname).toBe('/hotel')
    expect(url.search).toBe('?sslmode=require')
  })

  it('必須の値が無ければ終了コード 64 で止め、パスワードは出さない', () => {
    const res = run({ DB_HOST: base.DB_HOST, DB_PASSWORD: 'secret-value' })
    expect(res.status).toBe(64)
    expect(res.stdout).toBe('')
    expect(res.stderr).toContain('DB_USERNAME')
    expect(res.stderr).toContain('DB_NAME')
    expect(res.stderr).not.toContain('secret-value')
  })

  it('ポートが数字でなければ止める', () => {
    expect(run({ ...base, DB_PORT: '5432/evil' }).status).toBe(64)
  })
})
