import { expect, it, vi } from "vitest"
import { NextRequest } from "next/server"
import { memoryKv, DemoStorageError } from "./kv"
vi.mock("./kv", async original => ({ ...await original<typeof import("./kv")>(), kvConfigFromEnv: () => ({}), upstashKv: () => memoryKv() }))
import { handle } from "./http"
it("秘密を含む例外とURLをログに流さずrequestIdで追跡できる", async () => {
  vi.stubEnv("NEXT_PUBLIC_DEMO_MODE","true")
  const info = vi.spyOn(console,"info").mockImplementation(()=>{})
  const error = vi.spyOn(console,"error").mockImplementation(()=>{})
  const request = new NextRequest("https://example.test/api/demo/admin/session?password=SECRET",{headers:{cookie:"SECRET",authorization:"SECRET"}})
  const response = await handle(request,{},async()=>{throw new Error("SECRET")})
  expect(response.status).toBe(500)
  expect(response.headers.get("X-Request-Id")).toMatch(/^[a-f0-9-]{36}$/)
  expect(JSON.stringify([...info.mock.calls,...error.mock.calls])).not.toContain("SECRET")
  expect(JSON.parse(info.mock.calls[0][0])).toMatchObject({operation:"session",reason:"internal_error"})
  const unavailable = await handle(request,{},async()=>{throw new DemoStorageError("SECRET")})
  expect(unavailable.status).toBe(503)
  info.mockRestore(); error.mockRestore()
})
