#!/usr/bin/env node

import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

// PR で Docker のビルドと起動確認が要るかを決める（ci.yml の verify が呼ぶ）。
// アプリの TypeScript だけの変更は、型チェック・ビルド・E2E で確かめられるので省く。
// main への push では常に動かすので、ここで省いた分もリリースの前に必ず確かめられる。
const DOCKER_PATTERNS = [
  /^docker\//,
  /^\.github\/workflows\/ci\.yml$/,
  /^scripts\/ci-needs-docker\.mjs$/,
  /(^|\/)\.dockerignore$/,
  /(^|\/)package\.json$/,
  /^pnpm-(lock|workspace)\.yaml$/,
  /^\.(npmrc|nvmrc)$/,
  /(^|\/)tsconfig[^/]*\.json$/,
  /(^|\/)next\.config\.[^/]+$/,
  /^backend\/(prisma|assets)\//,
  /^frontend\/(middleware\.ts|app\/(livez|api)\/)/,
  // コンテナの起動・job の入口・環境変数
  /^backend\/src\/(index|app)\.ts$/,
  /^backend\/src\/jobs\//,
  /^backend\/src\/lib\/config\.ts$/,
]

export function needsDocker(files) {
  return files.some((file) => DOCKER_PATTERNS.some((pattern) => pattern.test(file)))
}

function main() {
  if (process.env.GITHUB_EVENT_NAME !== 'pull_request') {
    console.log('docker=true')
    return
  }
  // 差分が取れないときは例外で止める（黙って省かない）
  const out = execFileSync('git', ['diff', '--name-only', '--no-renames', '-z', 'HEAD^1', 'HEAD'], { encoding: 'utf8' })
  console.log(`docker=${needsDocker(out.split('\0').filter(Boolean))}`)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main()
