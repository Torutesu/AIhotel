import { describe, expect, it } from "vitest"

import { memoryKv } from "./kv"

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
