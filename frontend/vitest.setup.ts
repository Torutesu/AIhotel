// Vitest の共通セットアップ（#45）
import "@testing-library/jest-dom/vitest"
import { cleanup, configure } from "@testing-library/react"
import { afterEach, beforeEach, vi } from "vitest"

// 全件実行では jsdom の処理が一時的に遅れることがあるため、findBy/waitFor の既定の1秒だけで落とさない
// （Vitest のテスト全体の期限5秒よりは短くする）
configure({ asyncUtilTimeout: 2000 })

beforeEach(() => {
  // トークンはテストごとに空から始める（localStorage はテスト間で共有されるため）
  localStorage.clear()
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})
