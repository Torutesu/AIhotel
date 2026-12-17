// デモのトライアルを共有保存する先（サーバー専用）。
//
// Vercel の Marketplace から作れる Upstash Redis（無料枠）を REST API で使う。追加のライブラリは入れない。
// 接続情報は Vercel がプロジェクトに入れる環境変数（KV_REST_API_URL / KV_REST_API_TOKEN、
// または UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN）から読む。未設定なら共有保存は無効。

export interface DemoKv {
  get(key: string): Promise<string | null>
  /** 無ければ保存して true。既にあれば何もせず false。ttlMs を付けるとその時間で消える */
  setIfAbsent(key: string, value: string, ttlMs?: number): Promise<boolean>
  compareAndSet(key: string, expected: string, value: string): Promise<boolean>
  /** 今の値が expected のときだけ消す（期限つきロックの所有者だけが解除するため） */
  compareAndDelete(key: string, expected: string): Promise<boolean>
  hashCompareAndSet(key: string, field: string, expected: string, value: string): Promise<boolean>
  hashCompareAndDelete(key: string, field: string, expected: string): Promise<boolean>
  hgetall(key: string): Promise<Record<string, string>>
  hset(key: string, field: string, value: string): Promise<void>
  hdel(key: string, field: string): Promise<void>
  /** stringKey の値が expected のときだけ hashKey.field に書く（期限つきロックを外した書き込みを防ぐ） */
  hsetIfEquals(stringKey: string, expected: string, hashKey: string, field: string, value: string): Promise<boolean>
  /** 数を1増やし、最初の1回目なら ttlSeconds 秒で消えるようにする。増やした後の値を返す */
  incrWithTtl(key: string, ttlSeconds: number): Promise<number>
  del(key: string): Promise<void>
}

export class DemoStorageError extends Error {}

type Env = Record<string, string | undefined>

export function kvConfigFromEnv(env: Env): { url: string; token: string } | null {
  const url = env.KV_REST_API_URL || env.UPSTASH_REDIS_REST_URL
  const token = env.KV_REST_API_TOKEN || env.UPSTASH_REDIS_REST_TOKEN
  return url && token ? { url: url.replace(/\/$/, ""), token } : null
}

/** Upstash Redis の REST API（コマンドを JSON 配列で POST する） */
export function upstashKv(config: { url: string; token: string }): DemoKv {
  async function command<T>(...args: Array<string | number>): Promise<T> {
    const res = await fetch(config.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${config.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(args),
      cache: "no-store",
    }).catch(() => { throw new DemoStorageError("共有保存に接続できません") })
    const body = (await res.json().catch(() => null)) as { result?: T; error?: string } | null
    if (!res.ok || !body || body.error) {
      throw new DemoStorageError("共有保存に接続できません")
    }
    return body.result as T
  }

  return {
    get: (key) => command<string | null>("GET", key),
    async setIfAbsent(key, value, ttlMs) {
      const args: Array<string | number> = ttlMs === undefined
        ? ["SET", key, value, "NX"]
        : ["SET", key, value, "NX", "PX", ttlMs]
      return (await command<string | null>(...args)) === "OK"
    },
    async compareAndSet(key, expected, value) {
      const lua = "if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end redis.call('SET',KEYS[1],ARGV[2]); return 1"
      return (await command<number>("EVAL", lua, 1, key, expected, value)) === 1
    },
    async compareAndDelete(key, expected) {
      const lua = "if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end redis.call('DEL',KEYS[1]); return 1"
      return (await command<number>("EVAL", lua, 1, key, expected)) === 1
    },
    async hashCompareAndSet(key, field, expected, value) {
      const lua = "if redis.call('HGET',KEYS[1],ARGV[1]) ~= ARGV[2] then return 0 end redis.call('HSET',KEYS[1],ARGV[1],ARGV[3]); return 1"
      return (await command<number>("EVAL", lua, 1, key, field, expected, value)) === 1
    },
    async hashCompareAndDelete(key, field, expected) {
      const lua = "if redis.call('HGET',KEYS[1],ARGV[1]) ~= ARGV[2] then return 0 end redis.call('HDEL',KEYS[1],ARGV[1]); return 1"
      return (await command<number>("EVAL", lua, 1, key, field, expected)) === 1
    },
    async hgetall(key) {
      const flat = (await command<string[] | null>("HGETALL", key)) ?? []
      const out: Record<string, string> = {}
      for (let i = 0; i + 1 < flat.length; i += 2) out[flat[i]] = flat[i + 1]
      return out
    },
    async hset(key, field, value) {
      await command("HSET", key, field, value)
    },
    async hdel(key, field) {
      await command("HDEL", key, field)
    },
    async hsetIfEquals(stringKey, expected, hashKey, field, value) {
      const lua = "if redis.call('GET',KEYS[1]) ~= ARGV[1] then return 0 end redis.call('HSET',KEYS[2],ARGV[2],ARGV[3]); return 1"
      return (await command<number>("EVAL", lua, 2, stringKey, hashKey, expected, field, value)) === 1
    },
    async incrWithTtl(key, ttlSeconds) {
      // INCR と EXPIRE を分けると、期限の設定だけが失敗したとき失敗回数が消えないまま残る。
      // Redis 内で1つの脚本として実行し、期限の無い失敗回数（以前の途中失敗を含む）にも必ず期限を付ける
      const lua = "local count = redis.call('INCR', KEYS[1]) if redis.call('TTL', KEYS[1]) == -1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end return count"
      return command<number>("EVAL", lua, 1, key, ttlSeconds)
    },
    async del(key) {
      await command("DEL", key)
    },
  }
}

/** テスト用のメモリ上の実装 */
export function memoryKv(now: () => number = Date.now): DemoKv {
  const strings = new Map<string, string>()
  const stringExpires = new Map<string, number>()
  const hashes = new Map<string, Map<string, string>>()
  const counters = new Map<string, number>()
  const counterExpires = new Map<string, number>()
  function expireString(key: string) {
    if ((stringExpires.get(key) ?? Infinity) <= now()) { strings.delete(key); stringExpires.delete(key) }
  }
  function expireCounter(key: string) {
    if ((counterExpires.get(key) ?? Infinity) <= now()) { counters.delete(key); counterExpires.delete(key) }
  }
  return {
    // Redis と同じく、INCR した数も GET で読める
    get: async (key) => { expireString(key); expireCounter(key); return strings.get(key) ?? (counters.has(key) ? String(counters.get(key)) : null) },
    async setIfAbsent(key, value, ttlMs) {
      expireString(key)
      if (strings.has(key)) return false
      strings.set(key, value)
      if (ttlMs !== undefined) stringExpires.set(key, now() + ttlMs)
      return true
    },
    async compareAndSet(key, expected, value) {
      expireString(key)
      if (strings.get(key) !== expected) return false
      strings.set(key, value)
      stringExpires.delete(key)
      return true
    },
    async compareAndDelete(key, expected) {
      expireString(key)
      if (strings.get(key) !== expected) return false
      strings.delete(key)
      stringExpires.delete(key)
      return true
    },
    async hashCompareAndSet(key, field, expected, value) {
      if (hashes.get(key)?.get(field) !== expected) return false
      hashes.get(key)!.set(field, value)
      return true
    },
    async hashCompareAndDelete(key, field, expected) {
      if (hashes.get(key)?.get(field) !== expected) return false
      hashes.get(key)!.delete(field)
      return true
    },
    hgetall: async (key) => Object.fromEntries(hashes.get(key) ?? []),
    async hset(key, field, value) {
      if (!hashes.has(key)) hashes.set(key, new Map())
      hashes.get(key)!.set(field, value)
    },
    async hdel(key, field) {
      hashes.get(key)?.delete(field)
    },
    async hsetIfEquals(stringKey, expected, hashKey, field, value) {
      expireString(stringKey)
      if (strings.get(stringKey) !== expected) return false
      if (!hashes.has(hashKey)) hashes.set(hashKey, new Map())
      hashes.get(hashKey)!.set(field, value)
      return true
    },
    async incrWithTtl(key, ttlSeconds) {
      expireCounter(key)
      if (!counters.has(key)) counterExpires.set(key, now() + ttlSeconds * 1000)
      const next = (counters.get(key) ?? 0) + 1
      counters.set(key, next)
      return next
    },
    async del(key) {
      strings.delete(key)
      stringExpires.delete(key)
      hashes.delete(key)
      counters.delete(key)
      counterExpires.delete(key)
    },
  }
}
