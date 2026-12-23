// @ts-check
// コマンド: help / status / inspect / convert / run / flush
import { reportLogon } from './logon.mjs'
import { parseArgs } from 'node:util'
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { loadConfig } from './config.mjs'
import { readIntegrationKey } from './credential.mjs'
import { createApi, ApiError } from './api.mjs'
import { tapStructure } from './tap-inspect.mjs'
import { createOutbox } from './outbox.mjs'
import { acquireLock } from './lock.mjs'
import { createLogger, pruneLogs } from './log.mjs'
import { decodeBytes, parseCsv, toTable } from './csv.mjs'
import { isPiiHeader } from './pii.mjs'
import { DATASETS, buildPayloads } from './datasets.mjs'
import { EXIT, findFiles, loadDataset, runAgent } from './run.mjs'

const HELP = `DGAP（Data Gatherer APp）｜レブスト PMS・CMデータ自動取得アプリ

使い方: node revst-agent.mjs <コマンド> [--config config.json]

  logon <状態>           DGAP のWindowsログオン監視用（present / absent / unknown）
  status                 鍵と回線を確かめる（ホテル名とサーバーの時刻を出す）
  tap-structure <CSV>    TAPの帳票構造と既知の項目名だけを端末内で確認する
  inspect <CSV>          CSV の見出し・行数・文字コードを出す（対応表を書くとき）。個人情報らしい列に印を付ける
                           --headerRow N   見出しの行（既定 1）  --encoding shift_jis|utf-8|auto
  convert                設定どおりに CSV を読んで変換し、結果を出す（送らない）
                           --dataset <種類>  1種類だけ  --rows N  先頭 N 行を出す（既定 3）
  run                    変換して送る（タスクスケジューラから毎日呼ぶ）
                           --server-dry-run  サーバーで検証だけして保存しない（現地の確認用）
                           --keep-source     送った CSV を消さない
                           --confirm-large-drop  先の予約が前回の半分未満でも確定する（CSV を確かめてから）
                           --skip-business-date  業務日付の確認をしない
  flush                  ためていたデータだけを送り直す
  auth-required          TLの二段階認証待ちを記録・通知し、取得データの送信を停止
  auth-resumed           認証を完了した後、停止を解除（取得は改めてrunする）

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
      'confirm-large-drop': { type: 'boolean', default: false },
      'skip-business-date': { type: 'boolean', default: false },
    },
  })
  const command = positionals[0] ?? 'help'

  if (command === 'help' || command === '--help') {
    console.log(HELP)
    return EXIT.OK
  }

  if (command === 'tap-structure') {
    try {
      console.log(JSON.stringify(tapStructure(await readFile(positionals[1])), null, 2))
      return EXIT.OK
    } catch {
      console.error('TAPのCSVを確認できません。パス・文字コード・区切りを確認してください')
      return EXIT.CONFIG
    }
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

  if (command === 'auth-required') {
    await mkdir(config.stateDir, { recursive: true })
    await writeFile(join(config.stateDir, 'auth-required.json'), JSON.stringify({ source: 'TL_LINCOLN', requiredAt: new Date().toISOString() }))
  }

  let key
  try {
    key = readIntegrationKey(config.credential)
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    return EXIT.CONFIG
  }
  const api = createApi({ baseUrl: config.apiBaseUrl, key })

  if (command === 'logon') {
    await reportLogon(api, config.expectedHotelId, positionals[1] ?? '')
    return EXIT.OK
  }
  if (command === 'auth-resumed') {
    for (const ds of config.datasets.filter((d) => d.kind === 'site-controller-rates')) {
      for (const file of await findFiles(config.workDir, ds.file)) await rm(file, { force: true })
    }
    await rm(join(config.stateDir, 'auth-required.json'), { force: true })
    console.log('認証待ちの停止を解除しました。料金変更画面を改めて取得してから run してください')
    return EXIT.OK
  }
  if (command === 'auth-required') {
    const result = await runAgent({ ...config, datasets: [] }, { api, outbox: createOutbox(join(config.stateDir, 'outbox'), key), logger: createLogger(join(config.stateDir, 'logs')) })
    return result.code
  }
  if (command === 'status') {
    try {
      const status = await api.status()
      if (status.hotelId !== config.expectedHotelId) throw new ApiError('接続先の施設IDが端末設定と違います', { retryable: false })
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
      confirmLargeDrop: values['confirm-large-drop'],
      skipBusinessDate: values['skip-business-date'] || command === 'flush',
    })
    return result.code
  } finally {
    await release()
  }
}
