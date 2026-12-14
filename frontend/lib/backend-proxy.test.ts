import { describe, expect, it } from "vitest"
import { NextRequest } from "next/server"

import { BACKEND_PROXY_SECRET_HEADER, upstreamRequestHeaders } from "@/lib/backend-proxy"

const SECRET = "proxy-secret-for-tests-0123456789abcdef"

function requestWith(headers: Record<string, string>) {
  return new NextRequest("https://example.test/api/v1/auth/login", { headers })
}

describe("upstreamRequestHeaders の共有秘密（R-2-3）", () => {
  it("BACKEND_PROXY_SECRET があるときは、クライアントの同名ヘッダーを捨てて付け直す", () => {
    const headers = upstreamRequestHeaders(
      requestWith({ [BACKEND_PROXY_SECRET_HEADER]: "client-supplied" }),
      { BACKEND_PROXY_SECRET: SECRET }
    )
    expect(headers.get(BACKEND_PROXY_SECRET_HEADER)).toBe(SECRET)
  })

  it("BACKEND_PROXY_SECRET が無いときは、クライアントの同名ヘッダーを中継しない", () => {
    const headers = upstreamRequestHeaders(requestWith({ [BACKEND_PROXY_SECRET_HEADER]: "client-supplied" }), {})
    expect(headers.get(BACKEND_PROXY_SECRET_HEADER)).toBeNull()
  })

  it("X-Forwarded-For の解決は変えない", () => {
    const headers = upstreamRequestHeaders(
      requestWith({ "x-forwarded-for": "1.1.1.1, 203.0.113.9" }),
      { TRUSTED_PROXY_HOPS: "1" }
    )
    expect(headers.get("x-forwarded-for")).toBe("203.0.113.9")
  })
})
