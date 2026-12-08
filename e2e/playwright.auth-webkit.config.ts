import { defineConfig } from "@playwright/test"
import base from "./playwright.demo.config"
export default defineConfig({
  ...base,
  testMatch: ["operator-management.spec.ts", "operator-setup-readiness.spec.ts", "expired-operator-session.spec.ts", "ui-polish.spec.ts"],
  use: { ...base.use, browserName: "webkit", launchOptions: {}, viewport: {width:390,height:844} },
})
