#!/usr/bin/env node

import { pathToFileURL } from 'node:url'

// Release images は main に入ったコミットだけを対象にする。タグを打った時点で main の CI が
// 終わっていなくてもよいよう、ジョブの check run を待つ。対象は .github/workflows/ci.yml の
// 常時実行ジョブ。demo-auth は変更ファイルに応じてだけ現れるため、存在するときだけ成功を要求する。
export const REQUIRED_CHECKS = [
  'Type-check, lint, test, build',
  'Migrations, schema drift, seed',
  'Dependency audit (high / critical)',
  'E2E smoke (Playwright)',
  'Docker images build and smoke test',
]

export const OPTIONAL_CHECKS = ['demo-auth']

export const RELEASE_CHECK_TIMEOUT_MS = 30 * 60 * 1000
export const RELEASE_CHECK_POLL_MS = 30 * 1000
const REQUEST_TIMEOUT_MS = 15 * 1000
const PAGE_SIZE = 100

/** 同じ名前の古い check run（再実行前の失敗など）を除き、最後のものだけを返す */
export function latestCheckRunsByName(checkRuns) {
  const latest = new Map()
  for (const run of checkRuns) {
    if (!run || typeof run.name !== 'string') continue
    const previous = latest.get(run.name)
    if (!previous || (run.id ?? 0) >= (previous.id ?? 0)) latest.set(run.name, run)
  }
  return latest
}

/**
 * head_branch が分かるときは main の push で動いた run だけを見る。
 * 同じコミットでも、マージ前の PR 向けの成功を main の CI と混同しないため。
 * head_branch が無い応答形では、従来どおり全件を使う。
 */
export function checkRunsForMainBranch(checkRuns, checkSuites = new Map()) {
  const branchOf = (run) => run?.check_suite?.head_branch ?? checkSuites.get(run?.check_suite?.id)?.head_branch
  const hasBranchInfo = checkRuns.some((run) => branchOf(run) !== undefined)
  if (!hasBranchInfo) return checkRuns
  return checkRuns.filter((run) => branchOf(run) === 'main')
}

function stateOf(run) {
  if (!run) return 'missing'
  if (run.status !== 'completed') return run.status || 'unknown'
  return run.conclusion || 'completed without conclusion'
}

/**
 * check run の一覧を評価する。
 * success: 必須ジョブがすべて成功し、存在する任意ジョブも成功
 * pending: 失敗は無いが、不足・実行中がある
 * failed: 完了した対象ジョブに success 以外がある
 */
export function evaluateCheckRuns(checkRuns, { requiredChecks = REQUIRED_CHECKS, optionalChecks = OPTIONAL_CHECKS, checkSuites = null } = {}) {
  const latest = latestCheckRunsByName(checkRuns)
  const rows = []
  const failures = []
  let pending = false

  // GitHub Actions の再実行では、置き換わる前の check run がしばらく残る。
  // その check suite が完了扱いでない間は、古い成功・失敗・skip を結果に使わない
  const suiteIsIncomplete = (run) => {
    const id = run?.check_suite?.id
    if (!checkSuites || !Number.isInteger(id)) return false
    const suite = checkSuites.get(id)
    return !suite || suite.status !== 'completed'
  }

  const examine = (name, required) => {
    const run = latest.get(name)
    const state = stateOf(run)
    rows.push({ name, required, state, url: run?.html_url ?? null })
    if (!run) {
      if (required) pending = true
      return
    }
    if (suiteIsIncomplete(run) || run.status !== 'completed') {
      pending = true
      return
    }
    if (run.conclusion !== 'success') failures.push({ name, state, url: run.html_url ?? null })
  }

  for (const name of requiredChecks) examine(name, true)
  for (const name of optionalChecks) examine(name, false)

  return {
    status: failures.length > 0 ? 'failed' : pending ? 'pending' : 'success',
    rows,
    failures,
  }
}

async function fetchCheckRunsPage({ repo, sha, token, page, fetchImpl }) {
  // filter=all が必要。latest だと同じ名前の新しい PR 向け run だけが返り、
  // 先に終わった main の run が見えなくなることがある
  const response = await fetchImpl(
    `https://api.github.com/repos/${repo}/commits/${sha}/check-runs?per_page=${PAGE_SIZE}&page=${page}&filter=all`,
    {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  )
  if (!response.ok) {
    const body = (await response.text()).slice(0, 500)
    throw new Error(`check runs の取得に失敗しました（HTTP ${response.status}）: ${body}`)
  }
  const body = await response.json()
  return Array.isArray(body.check_runs) ? body.check_runs : []
}

export async function fetchAllCheckRuns({ repo, sha, token, fetchImpl = fetch }) {
  const runs = []
  for (let page = 1; ; page += 1) {
    const current = await fetchCheckRunsPage({ repo, sha, token, page, fetchImpl })
    runs.push(...current)
    if (current.length < PAGE_SIZE) return runs
  }
}

async function fetchCheckSuitesPage({ repo, sha, token, page, fetchImpl }) {
  const response = await fetchImpl(
    `https://api.github.com/repos/${repo}/commits/${sha}/check-suites?per_page=${PAGE_SIZE}&page=${page}`,
    {
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'x-github-api-version': '2022-11-28',
      },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    },
  )
  if (!response.ok) {
    const body = (await response.text()).slice(0, 500)
    throw new Error(`check suites の取得に失敗しました（HTTP ${response.status}）: ${body}`)
  }
  const body = await response.json()
  return Array.isArray(body.check_suites) ? body.check_suites : []
}

export async function fetchAllCheckSuites({ repo, sha, token, fetchImpl = fetch }) {
  const suites = []
  for (let page = 1; ; page += 1) {
    const current = await fetchCheckSuitesPage({ repo, sha, token, page, fetchImpl })
    suites.push(...current)
    if (current.length < PAGE_SIZE) return suites
  }
}

/**
 * check runs 本体には check_suite の id だけが載ることがあるため、suite も引いて
 * main の run だけに絞る。suite の status は再実行で変わるため、呼び出しごとに取り直す
 */
export async function fetchMainBranchCheckData({ repo, sha, token, fetchImpl = fetch }) {
  const [runs, suites] = await Promise.all([
    fetchAllCheckRuns({ repo, sha, token, fetchImpl }),
    fetchAllCheckSuites({ repo, sha, token, fetchImpl }),
  ])
  const checkSuites = new Map(suites.filter((suite) => Number.isInteger(suite?.id)).map((suite) => [suite.id, suite]))
  return { runs: checkRunsForMainBranch(runs, checkSuites), checkSuites }
}

export async function fetchMainBranchCheckRuns({ repo, sha, token, fetchImpl = fetch }) {
  return (await fetchMainBranchCheckData({ repo, sha, token, fetchImpl })).runs
}

function formatRows(rows) {
  return rows
    .map((row) => `- ${row.name}: ${row.state}${row.required ? '' : '（存在するときだけ必須）'}`)
    .join('\n')
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export async function waitForReleaseChecks({
  repo,
  sha,
  token,
  timeoutMs = RELEASE_CHECK_TIMEOUT_MS,
  pollMs = RELEASE_CHECK_POLL_MS,
  fetchImpl = fetch,
  log = console.log,
  now = () => Date.now(),
  sleepImpl = sleep,
}) {
  const deadline = now() + timeoutMs
  for (;;) {
    const { runs, checkSuites } = await fetchMainBranchCheckData({ repo, sha, token, fetchImpl })
    const result = evaluateCheckRuns(runs, { checkSuites })
    if (result.status === 'success') {
      log(`リリース対象のCIは成功しています:\n${formatRows(result.rows)}`)
      return result
    }
    if (result.status === 'failed') {
      throw new Error(`リリース対象のCIが成功していません:\n${formatRows(result.rows)}`)
    }
    if (now() + pollMs > deadline) {
      throw new Error(`リリース対象のCIが ${Math.round(timeoutMs / 60000)} 分以内に成功しませんでした:\n${formatRows(result.rows)}`)
    }
    log(`リリース対象のCIの完了を待ちます（${Math.round(pollMs / 1000)} 秒ごと）`)
    await sleepImpl(pollMs)
  }
}

export async function main(env = process.env) {
  const repo = env.GITHUB_REPOSITORY
  const sha = env.RELEASE_SHA || env.GITHUB_SHA
  const token = env.GITHUB_TOKEN
  if (!repo) throw new Error('GITHUB_REPOSITORY がありません')
  if (!sha) throw new Error('GITHUB_SHA がありません')
  if (!token) throw new Error('GITHUB_TOKEN がありません')
  await waitForReleaseChecks({ repo, sha, token })
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
if (isDirectRun) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exitCode = 1
  })
}
