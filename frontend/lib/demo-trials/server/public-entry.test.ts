import { expect, it } from "vitest"
import { publicTrialAccess } from "./public-entry"
const token = `v1.1800000000.${"a".repeat(43)}`
const env = { NEXT_PUBLIC_DEMO_MODE: "true", NEXT_PUBLIC_DEMO_ADMIN_CONSOLE: "", DEMO_PUBLIC_ENTRY_PATH: `/demo/demo-trial-12345678/${token}` }
it("公開トップと指定した1件だけに自動認証情報を渡す", () => {
  expect(publicTrialAccess(env, undefined)).toEqual({ trialId: "demo-trial-12345678", token })
  expect(publicTrialAccess(env, "demo-trial-12345678")).toEqual({ trialId: "demo-trial-12345678", token })
  expect(publicTrialAccess(env, "demo-trial-87654321")).toBeUndefined()
  expect(publicTrialAccess(env, ["demo-trial-12345678"])).toBeUndefined()
})
it("運営・非デモ・未設定・不正な設定では認証を省略しない", () => {
  expect(publicTrialAccess({ ...env, NEXT_PUBLIC_DEMO_ADMIN_CONSOLE: "true" }, undefined)).toBeUndefined()
  expect(publicTrialAccess({ ...env, NEXT_PUBLIC_DEMO_MODE: "" }, undefined)).toBeUndefined()
  expect(publicTrialAccess({ ...env, DEMO_PUBLIC_ENTRY_PATH: "" }, undefined)).toBeUndefined()
  expect(publicTrialAccess({ ...env, DEMO_PUBLIC_ENTRY_PATH: "https://example.test" }, undefined)).toBeUndefined()
})
