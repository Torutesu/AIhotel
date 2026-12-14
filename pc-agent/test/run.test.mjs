// @ts-check
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApi, ApiError } from '../src/api.mjs'
import { createOutbox } from '../src/outbox.mjs'
import { createLogger } from '../src/log.mjs'
import { validateConfig } from '../src/config.mjs'
import { checkBusinessDate } from '../src/businessDate.mjs'
import { EXIT, runAgent } from '../src/run.mjs'
import { acquireLock } from '../src/lock.mjs'

const NOW = new Date('2026-12-10T00:30:00Z') // JST 2026-12-10 09:30

async function setup() {
  const root = await mkdtemp(join(tmpdir(), 'revst-agent-'))
  const config = validateConfig(
    {
      apiBaseUrl: 'https://stg.example.com',
      credential: { type: 'env', name: 'X' },
      businessDate: { type: 'daily-data' },
      datasets: [
        { kind: 'daily-data', file: 'daily*.csv', columns: { date: '日付', soldRooms: '販売室数', totalRevenue: '室料' } },
        {
          kind: 'reservations', file: 'rsv*.csv', mode: 'upsert',
          columns: { reservationCode: '予約番号', bookedDate: '受付日', checkInDate: '到着日', nights: '泊数', rooms: '室数' },
        },
        { kind: 'groups', file: 'groups*.csv', required: false, columns: { code: 'コード', name: '団体名', stayStartDate: '到着', stayEndDate: '出発', rooms: '室数' } },
      ],
    },
    join(root, 'config.json')
  )
  await import('node:fs/promises').then((fs) => fs.mkdir(config.workDir, { recursive: true }))
  await writeFile(join(config.workDir, 'daily_1209.csv'), '日付,販売室数,室料\n2026/12/09,120,"2,400,000"\n')
  await writeFile(join(config.workDir, 'rsv_1210.csv'), '予約番号,受付日,到着日,泊数,室数\nA1,2026/11/01,2026/12/24,2,1\nA2,2026/12/09,2027/01/03,1,3\n')
  return { root, config }
}

/**
 * 受け口の代わり。fail で応答を変える
 * @param {(path: string, body: any) => { status: number, json?: unknown } | 'network'} [respond]
 */
function fakeServer(respond) {
  /** @type {{ path: string, body: any }[]} */
  const calls = []
  /** @type {typeof fetch} */
  const fetchImpl = async (url, init) => {
    const path = new URL(String(url)).pathname
    const body = init?.body ? JSON.parse(String(init.body)) : undefined
    calls.push({ path, body })
    const r = respond?.(path, body) ?? { status: 200 }
    if (r === 'network') throw new TypeError('fetch failed')
    const json = r.json ?? { success: r.status < 400, data: path.endsWith('/status') ? { hotelName: 'はいむるぶし', otaRefreshRequests: [] } : { imported: 1 } }
    return new Response(JSON.stringify(json), { status: r.status, headers: { 'Content-Type': 'application/json' } })
  }
  const api = createApi({ baseUrl: 'https://stg.example.com', key: 'rsk_test', fetchImpl, sleepImpl: async () => {} })
  return { api, calls }
}



test('実績と部屋タイプ別実績のファイル名の例は互いに読み込まない', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revst-agent-glob-'))
  await writeFile(join(root, 'daily_1209.csv'), 'date\n')
  await writeFile(join(root, 'room-daily_1209.csv'), 'date\n')
  const { findFiles } = await import('../src/run.mjs')
  assert.deepEqual((await findFiles(root, 'daily*.csv')).map((p) => p.split('/').at(-1)), ['daily_1209.csv'])
  assert.deepEqual((await findFiles(root, 'room-daily*.csv')).map((p) => p.split('/').at(-1)), ['room-daily_1209.csv'])
  await rm(root, { recursive: true, force: true })
})

test('変換して送り、送った CSV を消し、成功を報告する', async () => {
  const { root, config } = await setup()
  const { api, calls } = fakeServer()
  const outbox = createOutbox(join(config.stateDir, 'outbox'), 'rsk_test')
  const result = await runAgent(config, { api, outbox, logger: createLogger(join(root, 'logs'), { quiet: true }), now: NOW })
  assert.equal(result.code, EXIT.OK, result.message)
  const posts = calls.filter((c) => !c.path.endsWith('/status'))
  assert.deepEqual(posts.map((c) => c.path), [
    '/api/v1/integrations/imports/daily-data',
    '/api/v1/integrations/imports/reservations',
    '/api/v1/integrations/runs',
  ])
  assert.deepEqual(posts[0].body.rows, [{ date: '2026-12-09', soldRooms: 120, totalRevenue: 2400000 }])
  assert.equal(posts[1].body.mode, 'upsert')
  assert.equal(posts[1].body.stayFrom, '2026-12-03')
  assert.equal(posts[2].body.status, 'SUCCEEDED')
  assert.deepEqual(await readdir(config.workDir), [])
  await rm(root, { recursive: true, force: true })
})

test('回線が切れていたら暗号化してため、次の実行で古い順に送る', async () => {
  const { root, config } = await setup()
  const outbox = createOutbox(join(config.stateDir, 'outbox'), 'rsk_test')
  const logger = createLogger(join(root, 'logs'), { quiet: true })
  const offline = fakeServer(() => 'network')
  const first = await runAgent(config, { api: offline.api, outbox, logger, now: NOW })
  assert.equal(first.code, EXIT.OK, first.message)
  const files = await outbox.list()
  assert.equal(files.length, 3) // 実績・予約明細・実行の報告
  assert.deepEqual(await readdir(config.workDir), [], '暗号化してためたら CSV は消す')

  const online = fakeServer()
  const second = await runAgent({ ...config, datasets: [], businessDate: { type: 'none' } }, { api: online.api, outbox, logger, now: NOW })
  assert.equal(second.code, EXIT.OK, second.message)
  assert.deepEqual(online.calls.filter((c) => !c.path.endsWith('/status')).map((c) => c.path.split('/').pop()), ['daily-data', 'reservations', 'runs', 'runs'])
  assert.equal((await outbox.list()).length, 0)
  await rm(root, { recursive: true, force: true })
})

test('分割取り込みの途中で切れたら送り終わった chunk もためる', async () => {
  const { root, config } = await setup()
  await writeFile(
    join(config.workDir, 'rsv_1210.csv'),
    '予約番号,受付日,到着日,泊数,室数\nA1,2026/11/01,2026/12/24,2,1\nA2,2026/12/09,2027/01/03,1,3\nA3,2026/12/09,2027/03/10,1,1\n'
  )
  let reservationCalls = 0
  const offline = fakeServer((path) => {
    if (path.endsWith('/reservations')) {
      reservationCalls++
      if (reservationCalls >= 2) return 'network'
    }
    return { status: 200 }
  })
  const outbox = createOutbox(join(config.stateDir, 'outbox'), 'rsk_test')
  const result = await runAgent(config, { api: offline.api, outbox, logger: createLogger(join(root, 'logs'), { quiet: true }), now: NOW })
  assert.equal(result.code, EXIT.OK, result.message)
  const entries = []
  for (const file of await outbox.list()) entries.push(await outbox.read(file))
  const reservations = entries.filter((e) => e.kind === 'reservations')
  assert.equal(reservations.length, 2)
  const batches = reservations.map((e) => /** @type {{ id: string, chunkIndex: number }} */ (e.body.batch))
  assert.equal(batches[0].id, batches[1].id)
  assert.deepEqual(batches.map((b) => b.chunkIndex).sort(), [0, 1])

  // 途中の chunk は 202 でも確定まで手元に残し、回線が続かなくても全部そろえられるようにする
  let replayCalls = 0
  const failingReplay = fakeServer((path) => {
    if (path.endsWith('/reservations')) {
      replayCalls++
      return replayCalls === 1
        ? { status: 202, json: { success: true, data: { receivedChunks: 1, batch: {} } } }
        : 'network'
    }
    return { status: 200 }
  })
  const replay = await runAgent({ ...config, datasets: [], businessDate: { type: 'none' } }, { api: failingReplay.api, outbox, logger: createLogger(join(root, 'logs'), { quiet: true }), now: NOW })
  assert.equal(replay.code, EXIT.OK, replay.message)
  const remaining = []
  for (const file of await outbox.list()) remaining.push(await outbox.read(file))
  assert.equal(remaining.filter((e) => e.kind === 'reservations').length, 2)

  // 確定したら同じ分割取り込みの残りも消える
  let completionCalls = 0
  const completingReplay = fakeServer((path, body) => {
    if (path.endsWith('/reservations')) {
      completionCalls++
      return completionCalls === 1
        ? { status: 202, json: { success: true, data: { receivedChunks: 1, batch: body.batch } } }
        : { status: 200, json: { success: true, data: { batch: body.batch, deduplicated: false } } }
    }
    return { status: 200 }
  })
  const completed = await runAgent({ ...config, datasets: [], businessDate: { type: 'none' } }, { api: completingReplay.api, outbox, logger: createLogger(join(root, 'logs'), { quiet: true }), now: NOW })
  assert.equal(completed.code, EXIT.OK, completed.message)
  const afterCompletion = []
  for (const file of await outbox.list()) afterCompletion.push(await outbox.read(file))
  assert.equal(afterCompletion.filter((e) => e.kind === 'reservations').length, 0)
  await rm(root, { recursive: true, force: true })
})

test('回線が切れたままでも、期限を過ぎた未送信データは消す', async () => {
  const { root, config } = await setup()
  const outbox = createOutbox(join(config.stateDir, 'outbox'), 'rsk_test')
  await outbox.put({ kind: 'daily-data', path: '/api/v1/integrations/imports/daily-data', body: { rows: [{ date: '2026-11-20' }] }, rowCount: 1, note: '', createdAt: '2026-11-20T00:00:00.000Z' })
  await outbox.put({ kind: 'otb', path: '/api/v1/integrations/imports/otb', body: { rows: [{ stayDate: '2026-12-24' }] }, rowCount: 1, note: '', createdAt: '2026-12-09T00:00:00.000Z' })
  await writeFile(join(config.stateDir, 'outbox', 'broken.bin'), 'broken')
  const offline = fakeServer(() => 'network')
  const result = await runAgent(
    { ...config, datasets: [], businessDate: { type: 'none' } },
    { api: offline.api, outbox, logger: createLogger(join(root, 'logs'), { quiet: true }), now: NOW }
  )
  assert.equal(result.code, EXIT.FAILED)
  assert.match(result.message, /14日を過ぎて送れなかったデータを消しました/)
  const files = await outbox.list()
  assert(!files.includes('broken.bin'), '期限を確認できないデータは残さない')
  const remaining = []
  for (const file of files) remaining.push((await outbox.read(file)).kind)
  assert(!remaining.includes('daily-data'), '期限切れの実績データは残さない')
  assert(remaining.includes('otb'), '期限内のデータは回線が戻るまで残す')
  assert(remaining.includes('runs'), '今回の実行報告は新しいデータとしてためる')
  await rm(root, { recursive: true, force: true })
})

test('前日の実績が無くて中断するときも、期限を過ぎた未送信データは消す', async () => {
  const { root, config } = await setup()
  await writeFile(join(config.workDir, 'daily_1209.csv'), '日付,販売室数,室料\n2026/12/08,120,0\n')
  const outbox = createOutbox(join(config.stateDir, 'outbox'), 'rsk_test')
  await outbox.put({ kind: 'daily-data', path: '/api/v1/integrations/imports/daily-data', body: { rows: [{ date: '2026-11-20' }] }, rowCount: 1, note: '', createdAt: '2026-11-20T00:00:00.000Z' })
  const { api, calls } = fakeServer()
  const result = await runAgent(config, { api, outbox, logger: createLogger(join(root, 'logs'), { quiet: true }), now: NOW })
  assert.equal(result.code, EXIT.ABORTED)
  assert.equal((await outbox.list()).length, 0)
  assert.deepEqual(calls.map((c) => c.path), ['/api/v1/integrations/runs'])
  assert.equal(calls[0].body.status, 'ABORTED')
  assert.match(calls[0].body.message, /14日を過ぎて送れなかったデータを消しました/)
  await rm(root, { recursive: true, force: true })
})

test('データの誤り（400）はためずに失敗として報告し、CSV は残す', async () => {
  const { root, config } = await setup()
  const outbox = createOutbox(join(config.stateDir, 'outbox'), 'rsk_test')
  const { api, calls } = fakeServer((path) =>
    path.endsWith('/reservations') ? { status: 400, json: { success: false, error: '入力が正しくありません', errors: [{ field: 'rows.0.rooms', message: '室数は1以上' }] } } : { status: 200 }
  )
  const result = await runAgent(config, { api, outbox, logger: createLogger(join(root, 'logs'), { quiet: true }), now: NOW })
  assert.equal(result.code, EXIT.FAILED)
  assert.match(result.message, /予約明細/)
  assert.equal(calls.at(-1)?.body.status, 'FAILED')
  assert.equal((await outbox.list()).length, 0)
  assert.deepEqual(await readdir(config.workDir), ['rsv_1210.csv'])
  await rm(root, { recursive: true, force: true })
})

test('前日の実績がまだなら中断（ABORTED）を報告して何も送らない', async () => {
  const { root, config } = await setup()
  await writeFile(join(config.workDir, 'daily_1209.csv'), '日付,販売室数,室料\n2026/12/08,120,0\n')
  const outbox = createOutbox(join(config.stateDir, 'outbox'), 'rsk_test')
  const { api, calls } = fakeServer()
  const result = await runAgent(config, { api, outbox, logger: createLogger(join(root, 'logs'), { quiet: true }), now: NOW })
  assert.equal(result.code, EXIT.ABORTED)
  assert.deepEqual(calls.map((c) => c.path), ['/api/v1/integrations/runs'])
  assert.equal(calls[0].body.status, 'ABORTED')
  await rm(root, { recursive: true, force: true })
})

test('鍵が無効（401）なら送らずに止める', async () => {
  const { root, config } = await setup()
  const outbox = createOutbox(join(config.stateDir, 'outbox'), 'rsk_test')
  const { api, calls } = fakeServer(() => ({ status: 401, json: { success: false, error: '連携キーが無効です' } }))
  const result = await runAgent(config, { api, outbox, logger: createLogger(join(root, 'logs'), { quiet: true }), now: NOW })
  assert.equal(result.code, EXIT.FAILED)
  assert.equal(calls.length, 1)
  await rm(root, { recursive: true, force: true })
})

test('業務日付のファイル: 切り替わっていなければ中断', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revst-bd-'))
  await writeFile(join(root, 'bd.txt'), '業務日付：2026/12/09')
  const stale = await checkBusinessDate({ type: 'file', path: 'bd.txt' }, { workDir: root, now: NOW })
  assert.equal(stale.ok, false)
  await writeFile(join(root, 'bd.txt'), '2026年12月10日')
  assert.equal((await checkBusinessDate({ type: 'file', path: 'bd.txt' }, { workDir: root, now: NOW })).ok, true)
  assert.equal((await checkBusinessDate({ type: 'file', path: 'none.txt' }, { workDir: root, now: NOW })).ok, false)
  await rm(root, { recursive: true, force: true })
})

test('ためたデータは別の鍵では読めない', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revst-ob-'))
  const a = createOutbox(root, 'rsk_a')
  const file = await a.put({ kind: 'otb', path: '/x', body: { rows: [] }, rowCount: 0, note: '', createdAt: NOW.toISOString() })
  assert.equal((await a.read(file)).kind, 'otb')
  await assert.rejects(() => createOutbox(root, 'rsk_b').read(file))
  await rm(root, { recursive: true, force: true })
})

test('送信は 5xx を送り直し、400 はすぐ失敗にする', async () => {
  let n = 0
  const { api } = fakeServer(() => (++n < 3 ? { status: 503 } : { status: 200 }))
  await api.post('/x', {})
  assert.equal(n, 3)
  const bad = fakeServer(() => ({ status: 400, json: { success: false, error: 'だめ' } }))
  await assert.rejects(() => bad.api.post('/x', {}), (e) => e instanceof ApiError && e.status === 400 && !e.retryable)
  assert.equal(bad.calls.length, 1)
})

test('二重起動を防ぐ', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revst-lock-'))
  const release = await acquireLock(join(root, 'agent.lock'))
  assert.ok(release)
  assert.equal(await acquireLock(join(root, 'agent.lock')), null)
  await release()
  assert.ok(await acquireLock(join(root, 'agent.lock')))
  await rm(root, { recursive: true, force: true })
})

test('同じ時刻にためたものも、ためた順に並ぶ', async () => {
  const root = await mkdtemp(join(tmpdir(), 'revst-outbox-'))
  const outbox = createOutbox(root, 'rsk_test')
  const createdAt = '2026-12-10T05:30:00.000Z'
  for (let i = 0; i < 20; i++) await outbox.put({ kind: `k${i}`, path: '/x', body: {}, rowCount: 0, note: '', createdAt })
  const kinds = []
  for (const file of await outbox.list()) kinds.push((await outbox.read(file)).kind)
  assert.deepEqual(kinds, Array.from({ length: 20 }, (_, i) => `k${i}`))
  await rm(root, { recursive: true, force: true })
})
