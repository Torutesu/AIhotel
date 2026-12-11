import { defineConfig, devices } from '@playwright/test'
export default defineConfig({
  testDir:'./public',testMatch:'exports.spec.ts',workers:1,retries:0,timeout:90000,reporter:'list',
  use:{baseURL:'https://a-ihotel-frontend.vercel.app',locale:'ja-JP',timezoneId:'Asia/Tokyo'},
  projects:[{name:'chromium',use:{...devices['Desktop Chrome']}},{name:'webkit',use:{...devices['Desktop Safari']}}],
})
