// @ts-check
// コマンド: help / status / inspect / convert / run / flush
import { parseArgs } from 'node:util'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { loadConfig } from './config.mjs'
import { readIntegrationKey } from './credential.mjs'
import { createApi, ApiError } from './api.mjs'
import { createOutbox } from './outbox.mjs'
import { acquireLock } from './lock.mjs'
import { createLogger, pruneLogs } from './log.mjs'
import { decodeBytes, parseCsv, toTable } from './csv.mjs'
import { isPiiHeader } from './pii.mjs'
import { DATASETS, buildPayloads } from './datasets.mjs'
import { EXIT, findFiles, loadDataset, runAgent } from './run.mjs'

const HELP = `レブスト 取得 PC の送信プログラム

使い方: node revst-agent.mjs <コマンド> [--config config.json]

  status                 鍵と回線を確かめる（ホテル名とサーバーの時刻を出す）
  inspect <CSV>          CSV の見出し・行数・文字コードを出す（対応表を書くとき）。個人情報らしい列に印を付ける
                           --headerRow N   見出しの行（既定 1）  --encoding shift_jis|utf-8|auto
  convert                設定どおりに CSV を読んで変換し、結果を出す（送らない）
                           --dataset <種類>  1種類だけ  --rows N  先頭 N 行を出す（既定 3）
  run                    変換して送る（タスクスケジューラから毎日呼ぶ）
                           --server-dry-run  サーバーで検証だけして保存しない（現地の確認用）
                           --keep-source     送った CSV を消さない
                           --skip-business-date  業務日付の確認をしない
  flush                  ためていたデータだけを送り直す

終了コード: 0 成功 / 1 失敗 / 2 設定の誤り / 3 中断（業務日付） / 4 実行中（二重起動）`

/** @param {string[]} argv */
export async function main(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      config: { type: 'string', default: 'config.json' },
      dataset: { type: 'string' },
      rows: { type: 'string', default: '3' },
      headerRow: { type: 'string', default: '1' },
      encoding: { type: 'string', default: 'auto' },
      delimiter: { type: 'string', default: ',' },
      'server-dry-run': { type: 'boolean', default: false },
      'keep-source': { type: 'boolean', default: false },
      'skip-business-date': { type: 'boolean', default: false },
    },
  })
  const command = positionals[0] ?? 'help'

  if (command === 'help' || command === '--help') {
    console.log(HELP)
    return EXIT.OK
  }

  if (command === 'inspect') {
    const file = positionals[1]
    if (!file) {
      console.error('CSV のファイルを指定してください（例: node revst-agent.mjs inspect work\\予約.csv）')
      return EXIT.CONFIG
    }
    const decoded = decodeBytes(await readFile(file), /** @type {any} */ (values.encoding))
    const table = toTable(parseCsv(decoded.text, values.delimiter), Number(values.headerRow))
    console.log(`文字コード: ${decoded.encoding} / データの行数: ${table.records.length}`)
    console.log('見出し（[個人情報?] の列は対応表に書かないでください）:')
    table.headers.forEach((h, i) => {
      const filled = table.records.filter((r) => (r.cells[i] ?? '').trim() !== '').length
      console.log(`  #${i + 1} ${h || '(空)'}${isPiiHeader(h) ? '  [個人情報?]' : ''}  — 値のある行 ${filled}`)
    })
    return EXIT.OK
  }

  let config
  try {
    config = await loadConfig(values.config)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return EXIT.CONFIG
  }

  if (command === 'convert') {
    let failed = false
    for (const ds of config.datasets) {
      if (values.dataset && ds.kind !== values.dataset) continue
      const label = DATASETS[ds.kind].label
      const files = await findFiles(config.workDir, ds.file)
      console.log(`\n■ ${label}（${ds.kind}）— ${ds.file}: ${files.length} ファイル`)
      if (files.length === 0) continue
      const loaded = await loadDataset(ds, files)
      for (const p of loaded.problems) console.log(`  × ${p}`)
      for (const e of loaded.errors.slice(0, 20)) console.log(`  × ${e.file} の ${e.line} 行目「${e.field}」: ${e.reason}`)
      if (loaded.errors.length > 20) console.log(`  × ほか ${loaded.errors.length - 20} 件`)
      if (loaded.problems.length > 0 || loaded.errors.length > 0) {
        failed = true
        continue
      }
      console.log(`  変換できた行 ${loaded.rows.length} / 飛ばした行 ${loaded.skipped} / 文字コード ${loaded.encodings.join('・')}`)
      try {
        const built = buildPayloads(loaded.rows, { kind: ds.kind, mode: ds.mode, window: ds.window })
        for (const w of built.warnings) console.log(`  ! ${w}`)
        for (const p of built.payloads) console.log(`  → 送信 ${p.note ? `${p.note} ` : ''}${p.rowCount}行`)
      } catch (error) {
        failed = true
        console.log(`  × ${error instanceof Error ? error.message : String(error)}`)
      }
      const n = Number(values.rows)
      if (n > 0) console.log(JSON.stringify(loaded.rows.slice(0, n), null, 2).replace(/^/gm, '  '))
    }
    return failed ? EXIT.FAILED : EXIT.OK
  }

  let key
  try {
    key = readIntegrationKey(config.credential)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return EXIT.CONFIG
  }
  const api = createApi({ baseUrl: config.apiBaseUrl, key })

  if (command === 'status') {
    try {
      const status = await api.status()
      console.log(`接続できました: ${status.hotelName}（サーバーの時刻 ${status.serverTime}）`)
      const pending = (await createOutbox(join(config.stateDir, 'outbox'), key).list()).length
      console.log(`ためている未送信のデータ: ${pending} 件`)
      return EXIT.OK
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error))
      if (error instanceof ApiError && error.status === 401) console.error('連携キーが無効です（失効・期限切れ・入力の誤り）。設定タブの「連携キー」で確かめてください')
      if (error instanceof ApiError && error.status === 403) console.error('IP 制限の外か、テナントが止まっています。設定タブの「IP アドレス制限」を確かめてください')
      return EXIT.FAILED
    }
  }

  if (command !== 'run' && command !== 'flush') {
    console.error(`知らないコマンドです: ${command}\n\n${HELP}`)
    return EXIT.CONFIG
  }

  const logger = createLogger(join(config.stateDir, 'logs'))
  const release = await acquireLock(join(config.stateDir, 'agent.lock'))
  if (!release) {
    logger.warn('ほかの実行が動いているので終わります')
    return EXIT.LOCKED
  }
  try {
    await pruneLogs(join(config.stateDir, 'logs'), config.logRetentionDays)
    const outbox = createOutbox(join(config.stateDir, 'outbox'), key)
    const runConfig = command === 'flush' ? { ...config, datasets: [], businessDate: /** @type {const} */ ({ type: 'none' }) } : config
    const result = await runAgent(runConfig, {
      api,
      outbox,
      logger,
      serverDryRun: values['server-dry-run'],
      keepSource: values['keep-source'],
      skipBusinessDate: values['skip-business-date'] || command === 'flush',
    })
    return result.code
  } finally {
    await release()
  }
}
