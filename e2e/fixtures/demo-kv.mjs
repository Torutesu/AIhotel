// ローカルE2E専用。Upstash RESTプロトコルをメモリで再現し、外部データを変更しない。
import { createServer } from 'node:http'
const strings = new Map()
const stringExpires = new Map()
const hashes = new Map()

function expireString(key) {
  if ((stringExpires.get(key) ?? Infinity) <= Date.now()) {
    strings.delete(key)
    stringExpires.delete(key)
  }
}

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
    if (cmd === 'GET') {
      expireString(key)
      result = strings.get(key) ?? null
    } else if (cmd === 'SET') {
      expireString(key)
      const nx = args.includes('NX')
      if (!nx || !strings.has(key)) {
        strings.set(key, args[0])
        stringExpires.delete(key)
        const px = args.indexOf('PX')
        if (px !== -1) stringExpires.set(key, Date.now() + Number(args[px + 1]))
        result = 'OK'
      }
    } else if (cmd === 'EVAL') {
      const script = key
      const keyCount = Number(args[0])
      const keys = args.slice(1, 1 + keyCount)
      const values = args.slice(1 + keyCount)
      for (const item of keys) expireString(item)
      if (script.includes("redis.call('HSET',KEYS[2]")) {
        result = strings.get(keys[0]) === values[0] ? 1 : 0
        if (result) {
          if (!hashes.has(keys[1])) hashes.set(keys[1], new Map())
          hashes.get(keys[1]).set(values[1], values[2])
        }
      } else if (script.includes("redis.call('HDEL',KEYS[2]")) {
        result = strings.get(keys[0]) === values[0] ? 1 : 0
        if (result) hashes.get(keys[1])?.delete(values[1])
      } else if (script.includes("redis.call('HGET',KEYS[1]") && script.includes("redis.call('HDEL',KEYS[1]")) {
        const [redisKey] = keys
        const [field, expected] = values
        result = hashes.get(redisKey)?.get(field) === expected ? 1 : 0
        if (result) hashes.get(redisKey).delete(field)
      } else if (script.includes("redis.call('HGET',KEYS[1]") && script.includes("redis.call('HSET',KEYS[1]")) {
        const [redisKey] = keys
        const [field, expected, value] = values
        result = hashes.get(redisKey)?.get(field) === expected ? 1 : 0
        if (result) hashes.get(redisKey).set(field, value)
      } else if (script.includes("redis.call('DEL',KEYS[1])")) {
        result = strings.get(keys[0]) === values[0] ? 1 : 0
        if (result) {
          strings.delete(keys[0])
          stringExpires.delete(keys[0])
        }
      } else {
        result = strings.get(keys[0]) === values[0] ? 1 : 0
        if (result) {
          strings.set(keys[0], values[1])
          stringExpires.delete(keys[0])
        }
      }
    } else if (cmd === 'HGETALL') result = Array.from(hashes.get(key) ?? []).flat()
    else if (cmd === 'HSET') {
      if (!hashes.has(key)) hashes.set(key, new Map())
      hashes.get(key).set(args[0], args[1]); result = 1
    } else if (cmd === 'HDEL') result = Number(hashes.get(key)?.delete(args[0]) ?? false)
    else if (cmd === 'INCR') {
      expireString(key)
      result = Number(strings.get(key) ?? 0) + 1
      strings.set(key, String(result))
    } else if (cmd === 'EXPIRE') {
      expireString(key)
      result = Number(strings.has(key))
      if (result) stringExpires.set(key, Date.now() + Number(args[0]) * 1000)
    } else if (cmd === 'DEL') {
      strings.delete(key)
      stringExpires.delete(key)
      hashes.delete(key)
      result = 1
    } else throw new Error('unsupported command')
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ result }))
  } catch { res.writeHead(400).end(JSON.stringify({ error: 'invalid test command' })) }
}).listen(4199, '127.0.0.1')
