import { afterEach, describe, expect, it, vi } from "vitest"

import { memoryKv, upstashKv } from "./kv"

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("memoryKv の期限つきロック", () => {
  it("期限までは2件目を拒否し、期限後は再取得できる", async () => {
    let time = 1_800_000_000_000
    const kv = memoryKv(() => time)

    expect(await kv.setIfAbsent("lock", "first", 10_000)).toBe(true)
    expect(await kv.setIfAbsent("lock", "second", 10_000)).toBe(false)
    time += 9_999
    expect(await kv.setIfAbsent("lock", "second", 10_000)).toBe(false)
    time += 1
    expect(await kv.setIfAbsent("lock", "second", 10_000)).toBe(true)
    expect(await kv.get("lock")).toBe("second")
  })

  it("compareAndDelete は所有者が同じときだけ消す", async () => {
    const kv = memoryKv()
    await kv.setIfAbsent("lock", "owner", 10_000)

    expect(await kv.compareAndDelete("lock", "other")).toBe(false)
    expect(await kv.get("lock")).toBe("owner")
    expect(await kv.compareAndDelete("lock", "owner")).toBe(true)
    expect(await kv.get("lock")).toBeNull()
  })

  it("hash への書き込みは所有者が同じときだけ行う", async () => {
    const kv = memoryKv()
    await kv.setIfAbsent("lock", "owner", 10_000)

    expect(await kv.hsetIfEquals("lock", "other", "trials", "1", "bad")).toBe(false)
    expect(await kv.hgetall("trials")).toEqual({})
    expect(await kv.hsetIfEquals("lock", "owner", "trials", "1", "good")).toBe(true)
    expect(await kv.hgetall("trials")).toEqual({ 1: "good" })
  })
})

describe("upstashKv の失敗回数", () => {
  it("加算と期限設定を分けず、1つのEVALで送る", async () => {
    const bodies: unknown[] = []
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)))
      return new Response(JSON.stringify({ result: 1 }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })
    }))

    const kv = upstashKv({ url: "https://kv.example.test", token: "token" })
    await expect(kv.incrWithTtl("demo:fail:scope:ip", 900)).resolves.toBe(1)

    expect(bodies).toHaveLength(1)
    const command = bodies[0] as unknown[]
    expect(command[0]).toBe("EVAL")
    expect(command[1]).toEqual(expect.stringContaining("INCR"))
    expect(command[1]).toEqual(expect.stringContaining("TTL"))
    expect(command[1]).toEqual(expect.stringContaining("EXPIRE"))
    expect(command.slice(2)).toEqual([1, "demo:fail:scope:ip", 900])
  })
})
