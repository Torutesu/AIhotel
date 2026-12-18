import { describe, expect, it } from "vitest"
import { metadataBaseUrl } from "./metadata-base"

describe("metadataBaseUrl", () => {
  it("公開URLを使い、裸のホスト名にはhttpsを補う", () => {
    expect(metadataBaseUrl("https://app.example.com")?.href).toBe("https://app.example.com/")
    expect(metadataBaseUrl("app.example.com")?.href).toBe("https://app.example.com/")
  })

  it("公開URLが無いときはVercelの本番ホストを使う", () => {
    expect(metadataBaseUrl("", "revest.example.vercel.app")?.href).toBe("https://revest.example.vercel.app/")
  })

  it("不正な値や未設定ではmetadataBaseを付けない", () => {
    expect(metadataBaseUrl("https://")).toBeUndefined()
    expect(metadataBaseUrl("ftp://app.example.com")).toBeUndefined()
    expect(metadataBaseUrl()).toBeUndefined()
  })
})
