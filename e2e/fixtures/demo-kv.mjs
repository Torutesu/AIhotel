// ローカルE2E専用。Upstash RESTプロトコルをメモリで再現し、外部データを変更しない。
import { createServer } from 'node:http'
const strings = new Map()
const hashes = new Map()
if (process.env.PUBLIC_DEMO_FIXTURE === 'true') {
  strings.set('demo:admin', JSON.stringify({ passwordHash: 'unused-test-only', signingKey: 'public-demo-test-signing-key' }))
  const id = 'demo-trial-12345678'
  hashes.set('demo:trials', new Map([[id, JSON.stringify({
    id, name: '公開デモ', kind: 'PROSPECT_HOTEL', loginEmail: 'public@trial.example.com',
    expiresAt: '2099-01-01T00:00:00.000Z', createdAt: '2026-12-08T00:00:00.000Z',
    isActive: true, secret: 'public-demo-fixture-secret', note: null, lastLoginAt: null,
  })]]))
}
createServer(async (req, res) => {
  if (req.method === 'GET') { res.end('ready'); return }
  if (req.headers.authorization !== 'Bearer local-e2e-only') { res.writeHead(401).end(); return }
  let body = ''
  for await (const chunk of req) body += chunk
  try {
    const [cmd, key, ...args] = JSON.parse(body)
    let result = null
    if (cmd === 'GET') result = strings.get(key) ?? null
    else if (cmd === 'SET') {
      if (!strings.has(key)) { strings.set(key, args[0]); result = 'OK' }
    } else if (cmd === 'EVAL') {
      if (key.includes('HGET') && key.includes('HDEL')) {
        const [redisKey, field, expected] = args.slice(1)
        result = hashes.get(redisKey)?.get(field) === expected ? 1 : 0
        if (result) hashes.get(redisKey).delete(field)
      } else if (key.includes('HGET')) {
        const [redisKey, field, expected, value] = args.slice(1)
        result = hashes.get(redisKey)?.get(field) === expected ? 1 : 0
        if (result) hashes.get(redisKey).set(field, value)
      } else {
        const target = args[1]
        result = strings.get(target) === args[2] ? 1 : 0
        if (result) strings.set(target, args[3])
      }
    }
    else if (cmd === 'HGETALL') result = Array.from(hashes.get(key) ?? []).flat()
    else if (cmd === 'HSET') {
      if (!hashes.has(key)) hashes.set(key, new Map())
      hashes.get(key).set(args[0], args[1]); result = 1
    } else if (cmd === 'HDEL') result = Number(hashes.get(key)?.delete(args[0]) ?? false)
    else if (cmd === 'INCR') { result = Number(strings.get(key) ?? 0) + 1; strings.set(key, String(result)) }
    else if (cmd === 'EXPIRE') result = 1
    else if (cmd === 'DEL') { strings.delete(key); hashes.delete(key); result = 1 }
    else throw new Error('unsupported command')
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ result }))
  } catch { res.writeHead(400).end(JSON.stringify({ error: 'invalid test command' })) }
}).listen(4199, '127.0.0.1')
