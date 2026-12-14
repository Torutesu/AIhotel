import assert from 'node:assert/strict'
import test from 'node:test'

import { checkRunsForMainBranch, evaluateCheckRuns, fetchMainBranchCheckRuns, latestCheckRunsByName, REQUIRED_CHECKS } from './verify-release-checks.mjs'

function passingRuns() {
  return REQUIRED_CHECKS.map((name, index) => ({
    id: index + 1,
    name,
    status: 'completed',
    conclusion: 'success',
  }))
}

test('必須ジョブがすべて成功し、demo-auth が無ければ成功', () => {
  assert.equal(evaluateCheckRuns(passingRuns()).status, 'success')
})

test('必須ジョブが無ければ完了待ち', () => {
  const runs = passingRuns().filter((run) => run.name !== 'E2E smoke (Playwright)')
  const result = evaluateCheckRuns(runs)
  assert.equal(result.status, 'pending')
  assert.equal(result.rows.find((row) => row.name === 'E2E smoke (Playwright)')?.state, 'missing')
})

test('実行中のジョブは失敗ではなく完了待ち', () => {
  const runs = passingRuns()
  runs[0] = { ...runs[0], status: 'in_progress', conclusion: null }
  assert.equal(evaluateCheckRuns(runs).status, 'pending')
})

test('完了した必須ジョブの失敗はリリースを止める', () => {
  const runs = passingRuns()
  runs[1] = { ...runs[1], conclusion: 'failure' }
  const result = evaluateCheckRuns(runs)
  assert.equal(result.status, 'failed')
  assert.deepEqual(result.failures.map((failure) => failure.name), ['Migrations, schema drift, seed'])
})

test('同じ名前の古い失敗より新しい成功を使う', () => {
  const runs = passingRuns()
  runs.push({ id: 100, name: 'E2E smoke (Playwright)', status: 'completed', conclusion: 'failure' })
  runs.push({ id: 101, name: 'E2E smoke (Playwright)', status: 'completed', conclusion: 'success' })
  assert.equal(evaluateCheckRuns(runs).status, 'success')
  assert.equal(latestCheckRunsByName(runs).get('E2E smoke (Playwright)')?.id, 101)
})

test('demo-auth は存在するときだけ成功を要求する', () => {
  const failedDemo = [...passingRuns(), { id: 100, name: 'demo-auth', status: 'completed', conclusion: 'failure' }]
  assert.equal(evaluateCheckRuns(failedDemo).status, 'failed')

  const runningDemo = [...passingRuns(), { id: 100, name: 'demo-auth', status: 'in_progress', conclusion: null }]
  assert.equal(evaluateCheckRuns(runningDemo).status, 'pending')
})

test('head_branch が分かるときは main の run だけを使う', () => {
  const runs = passingRuns().map((run) => ({ ...run, check_suite: { head_branch: 'release-topic' } }))
  assert.deepEqual(checkRunsForMainBranch(runs), [])
  const mainRuns = passingRuns().map((run) => ({ ...run, check_suite: { head_branch: 'main' } }))
  assert.deepEqual(checkRunsForMainBranch([...runs, ...mainRuns]), mainRuns)
  assert.equal(evaluateCheckRuns(checkRunsForMainBranch([...runs, ...mainRuns])).status, 'success')
})

test('check run に id だけあるときは check suite を引いて main の run だけを使う', async () => {
  const mainRuns = passingRuns().map((run) => ({ ...run, check_suite: { id: 10 } }))
  const failedTopicRuns = passingRuns().map((run, index) => ({
    ...run,
    id: index + 100,
    conclusion: 'failure',
    check_suite: { id: 20 },
  }))
  const fetchImpl = async (url) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (url.includes('/check-suites?')) {
        return {
          check_suites: [
            { id: 10, head_branch: 'main', status: 'completed' },
            { id: 20, head_branch: 'release-topic', status: 'completed' },
          ],
        }
      }
      return { check_runs: [...mainRuns, ...failedTopicRuns] }
    },
    text: async () => '',
  })

  const runs = await fetchMainBranchCheckRuns({ repo: 'owner/repo', sha: 'sha', token: 'token', fetchImpl })
  assert.deepEqual(runs, mainRuns)
  assert.equal(evaluateCheckRuns(runs).status, 'success')
})

test('再実行中の check suite では古い成功を使わない', () => {
  const runs = passingRuns().map((run) => ({ ...run, check_suite: { id: 10 } }))
  const checkSuites = new Map([[10, { id: 10, status: 'in_progress' }]])
  assert.equal(evaluateCheckRuns(runs, { checkSuites }).status, 'pending')
})

test('再実行中の check suite では古い失敗や skip を確定しない', () => {
  for (const conclusion of ['failure', 'skipped']) {
    const run = { id: 1, name: 'job', status: 'completed', conclusion, check_suite: { id: 10 } }
    const checkSuites = new Map([[10, { id: 10, status: 'queued' }]])
    assert.equal(evaluateCheckRuns([run], { requiredChecks: ['job'], optionalChecks: [], checkSuites }).status, 'pending')
  }
})
