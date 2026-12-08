import { describe, it, expect } from "vitest"

import { clientIpOptionsFromEnv, resolveClientIp } from "@/lib/client-ip"

describe("resolveClientIp（#85）", () => {
  it("前段プロキシ1段なら右端（プロキシが追記した接続元）を使い、クライアントが送った値は無視する", () => {
    // 攻撃者が "1.1.1.1" を送り、前段プロキシが実際の接続元 203.0.113.9 を追記した
    expect(resolveClientIp("1.1.1.1, 203.0.113.9", { onVercel: false, trustedHops: 1 })).toBe("203.0.113.9")
  })

  it("前段プロキシ2段なら右から2番目を使う", () => {
    expect(
      resolveClientIp("1.1.1.1, 203.0.113.9, 10.0.0.5", { onVercel: false, trustedHops: 2 })
    ).toBe("203.0.113.9")
  })

  it("Vercel ではエッジが設定し直した先頭の値を使う", () => {
    expect(resolveClientIp("198.51.100.7", { onVercel: true, trustedHops: 1 })).toBe("198.51.100.7")
  })

  it("値が無い・段数より短いときは推測しない", () => {
    expect(resolveClientIp(null, { onVercel: false, trustedHops: 1 })).toBeNull()
    expect(resolveClientIp(" , ", { onVercel: false, trustedHops: 1 })).toBeNull()
    expect(resolveClientIp("203.0.113.9", { onVercel: false, trustedHops: 2 })).toBeNull()
  })

  it("環境変数の既定は1段で、不正な値も1段として扱う", () => {
    expect(clientIpOptionsFromEnv({})).toEqual({ onVercel: false, trustedHops: 1 })
    expect(clientIpOptionsFromEnv({ TRUSTED_PROXY_HOPS: "abc" }).trustedHops).toBe(1)
    expect(clientIpOptionsFromEnv({ TRUSTED_PROXY_HOPS: "2", VERCEL: "1" })).toEqual({
      onVercel: true,
      trustedHops: 2,
    })
  })
})

// AWS の本番構成（#139 / R-2-3）。各段は X-Forwarded-For の右端に「自分に接続してきた相手」を追記する。
// クライアントが送った値は左に残るので、信頼できる段数だけ右から数える
describe("AWS の構成での X-Forwarded-For（#139）", () => {
  const viewer = "203.0.113.9"
  const spoofed = "1.1.1.1"
  const cloudFrontEdge = "130.176.0.10"

  it("ALB → Next.js（TRUSTED_PROXY_HOPS=1）: ALB が追記した接続元を使い、クライアントが送った値は無視する", () => {
    // ALB（追記モード・既定）は、届いた値の右にクライアントの IP を足す
    const options = clientIpOptionsFromEnv({ TRUSTED_PROXY_HOPS: "1" })
    expect(resolveClientIp(viewer, options)).toBe(viewer)
    expect(resolveClientIp(`${spoofed}, ${viewer}`, options)).toBe(viewer)
  })

  it("CloudFront → ALB → Next.js（TRUSTED_PROXY_HOPS=2）: CloudFront が追記した閲覧者の IP を使う", () => {
    // CloudFront が閲覧者の IP を、ALB が CloudFront のエッジの IP を、それぞれ右に足す
    const options = clientIpOptionsFromEnv({ TRUSTED_PROXY_HOPS: "2" })
    expect(resolveClientIp(`${viewer}, ${cloudFrontEdge}`, options)).toBe(viewer)
    expect(resolveClientIp(`${spoofed}, ${viewer}, ${cloudFrontEdge}`, options)).toBe(viewer)
    // 偽の値を何個並べても、右から2番目は CloudFront が見た接続元のまま
    expect(resolveClientIp(`9.9.9.9, ${spoofed}, ${viewer}, ${cloudFrontEdge}`, options)).toBe(viewer)
  })

  it("CloudFront の段を数え忘れる（TRUSTED_PROXY_HOPS=1 のまま）と、全員が CloudFront のエッジの IP になる", () => {
    // 設定の誤りを見つけやすいよう、起きることを固定しておく（ログインのレート制限が全員で共有される）
    const options = clientIpOptionsFromEnv({ TRUSTED_PROXY_HOPS: "1" })
    expect(resolveClientIp(`${viewer}, ${cloudFrontEdge}`, options)).toBe(cloudFrontEdge)
  })

  it("CloudFront を通らずに ALB へ直接来た（段数が足りない）なら推測しない", () => {
    const options = clientIpOptionsFromEnv({ TRUSTED_PROXY_HOPS: "2" })
    expect(resolveClientIp(viewer, options)).toBeNull()
  })
})
