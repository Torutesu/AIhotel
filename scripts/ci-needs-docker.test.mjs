import assert from 'node:assert/strict'
import test from 'node:test'
import { needsDocker } from './ci-needs-docker.mjs'

test('イメージの作り方・依存・マイグレーション・起動の入口の変更では Docker を動かす', () => {
  for (const file of [
    'docker/backend.Dockerfile',
    'pnpm-lock.yaml',
    'package.json',
    'frontend/package.json',
    'shared/tsconfig.json',
    'frontend/next.config.mjs',
    'backend/prisma/migrations/20261231030000_x/migration.sql',
    'backend/src/index.ts',
    'backend/src/jobs/daily.ts',
    '.github/workflows/ci.yml',
  ]) {
    assert.equal(needsDocker(['README.md', file]), true, file)
  }
})

test('アプリのコードだけの変更では省く', () => {
  assert.equal(needsDocker(['backend/src/services/dashboardService.ts', 'frontend/components/a.tsx', 'docs/a.md']), false)
  assert.equal(needsDocker([]), false)
})
