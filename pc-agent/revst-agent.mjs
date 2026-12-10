#!/usr/bin/env node
// @ts-check
// 取得 PC の送信プログラムの入口。使い方は README.md（`node revst-agent.mjs help`）
import { main } from './src/cli.mjs'

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code
  },
  (error) => {
    console.error(`予期しないエラー: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
)
