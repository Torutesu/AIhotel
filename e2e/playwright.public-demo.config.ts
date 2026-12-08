import { createHmac } from "node:crypto"
import { defineConfig } from "@playwright/test"
import base from "./playwright.demo.config"
const id = "demo-trial-12345678"
const exp = Math.floor(Date.parse("2099-01-01T00:00:00.000Z") / 1000)
const signature = createHmac("sha256", "public-demo-fixture-secret").update(`trial-access:${id}:${exp}`).digest("base64url")
const servers = Array.isArray(base.webServer) ? base.webServer : [base.webServer!]
export default defineConfig({
  ...base,
  testDir: "./public-demo-tests",
  webServer: servers.map((server, index) => ({ ...server, env: {
    ...server.env,
    ...(index === 0 ? { PUBLIC_DEMO_FIXTURE: "true" } : {
      NEXT_PUBLIC_DEMO_ADMIN_CONSOLE: "",
      DEMO_PUBLIC_ENTRY_PATH: `/demo/${id}/v1.${exp}.${signature}`,
    }),
  } })),
})
