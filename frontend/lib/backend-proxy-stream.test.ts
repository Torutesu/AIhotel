import { afterEach, describe, expect, it, vi } from "vitest"
import { NextRequest } from "next/server"

import { GET, POST } from "@/app/api/[...path]/route"

function streamOf(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text))
      controller.close()
    },
  })
}

const context = { params: Promise.resolve({ path: ["v1", "auth", "login"] }) }

afterEach(() => {
  vi.unstubAllGlobals()
})

describe("API中継のストリーム転送", () => {
  it("リクエスト本文をメモリへ展開せず、そのまま backend へ流す", async () => {
    let upstreamInit: RequestInit | undefined
    vi.stubGlobal("fetch", vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      upstreamInit = init
      return new Response("ok")
    }))

    const request = new NextRequest("https://example.test/api/v1/auth/login", {
      method: "POST",
      body: streamOf("payload"),
      duplex: "half",
    } as ConstructorParameters<typeof NextRequest>[1])

    const response = await POST(request, context)

    expect(response.status).toBe(200)
    expect(typeof (upstreamInit?.body as ReadableStream | undefined)?.getReader).toBe("function")
    expect((upstreamInit as RequestInit & { duplex?: string } | undefined)?.duplex).toBe("half")
  })

  it("backend応答をメモリへ展開せず、そのままブラウザへ流す", async () => {
    const upstreamBody = streamOf("large response")
    vi.stubGlobal("fetch", vi.fn(async () => new Response(upstreamBody)))

    const request = new NextRequest("https://example.test/api/v1/auth/login")
    const response = await GET(request, context)

    expect(response.status).toBe(200)
    expect(response.body).toBe(upstreamBody)
    expect(await response.text()).toBe("large response")
  })
})
