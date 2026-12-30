// @ts-check
// 1回の実行: CSV を読む → 変換 → 業務日付の確認 → ためたデータを送り直す → 今回の分を送る → 報告。
// 数字は CSV から変換するだけで、AI に作らせない（導入計画 §2.1）
import { checkObservation } from './observation.mjs'
import { randomUUID } from 'node:crypto'
import { addDays, todayJst } from './dates.mjs'
import { readdir, readFile, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { decodeBytes, parseCsv, toTable } from './csv.mjs'
import { checkMapping, convertRows } from './convert.mjs'
import { DATASETS, buildPayloads, MAX_PAYLOAD_BYTES } from './datasets.mjs'
import { businessDateFilePath, checkBusinessDate } from './businessDate.mjs'
import { createdAtOf } from './outbox.mjs'
import { ApiError } from './api.mjs'

/** @typedef {import('./config.mjs').AgentConfig} AgentConfig */
/** @typedef {import('./config.mjs').DatasetConfig} DatasetConfig */
/** @typedef {import('./datasets.mjs').Payload} Payload */
/** @typedef {import('./log.mjs').Logger} Logger */
/** @typedef {ReturnType<typeof import('./api.mjs').createApi>} Api */
/** @typedef {ReturnType<typeof import('./outbox.mjs').createOutbox>} Outbox */

export const EXIT = { OK: 0, FAILED: 1, CONFIG: 2, ABORTED: 3, LOCKED: 4, QUEUED: 5 }

/** ファイル名の * と ? だけの簡単な照合 @param {string} pattern */
export function globToRegExp(pattern) {
  const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')
  return new RegExp(`^${escaped}$`, 'i')
}

/** @param {string} dir @param {string} pattern */
export async function findFiles(dir, pattern) {
  const re = globToRegExp(pattern)
  const names = await readdir(dir).catch(() => /** @type {string[]} */ ([]))
  return names.filter((n) => re.test(n)).sort().map((n) => join(dir, n))
}

/**
 * CSV を読んで変換する（送らない）
 * @param {DatasetConfig} ds
 * @param {string[]} files
 */
export async function loadDataset(ds, files) {
  const def = DATASETS[ds.kind]
  /** @type {Record<string, unknown>[]} */
  const rows = []
  /** @type {string[]} */
  const problems = []
  /** @type {{ file: string, line: number, field: string, reason: string }[]} */
  const errors = []
  let observationText = ''
  let skipped = 0
  const encodings = new Set()
  for (const file of files) {
    const decoded = decodeBytes(await readFile(file), ds.encoding ?? 'auto')
    if (ds.kind === 'site-controller-rates') observationText = decoded.text
    encodings.add(decoded.encoding)
    const table = toTable(parseCsv(decoded.text, ds.delimiter ?? ','), ds.headerRow ?? 1)
    const mappingProblems = checkMapping(ds.columns, table.headers, def.fields, ds.skip)
    if (mappingProblems.length > 0) {
      problems.push(...mappingProblems.map((p) => `${file}: ${p}`))
      continue
    }
    const result = convertRows(table, ds.columns, def.fields, ds.skip, ds.kind === 'daily-room-data' || ds.kind === 'ota-channel-data' || ds.kind === 'review-scores')
    rows.push(...result.rows)
    errors.push(...result.errors.map((e) => ({ file, ...e })))
    skipped += result.skipped
  }
  return { rows, problems, errors, skipped, observationText, encodings: [...encodings] }
}

/** @param {Payload} p */
const describe = (p) => `${DATASETS[p.kind]?.label ?? p.kind}${p.note ? `（${p.note}）` : ''} ${p.rowCount}行`

/** @param {Record<string, unknown>} body */
const batchIdOfBody = (body) => {
  const batch = body.batch
  if (batch && typeof batch === 'object' && typeof /** @type {Record<string, unknown>} */ (batch).id === 'string') {
    return /** @type {string} */ (/** @type {Record<string, unknown>} */ (batch).id)
  }
  // 履歴送信（reservation-snapshots）は batch ではなく runId で分割と確定を結ぶ
  return typeof body.runId === 'string' ? body.runId : null
}

/**
 * @param {AgentConfig} config
 * @param {{
 *   api: Api,
 *   outbox: Outbox,
 *   logger: Logger,
 *   now?: Date,
 *   serverDryRun?: boolean,
 *   keepSource?: boolean,
 *   confirmLargeDrop?: boolean,
 *   skipBusinessDate?: boolean,
 * }} deps
 * @returns {Promise<{ code: number, message: string }>}
 */
export async function runAgent(config, deps) {
  const { outbox, logger } = deps
  const api = { ...deps.api, post: (/** @type {string} */ path, /** @type {Record<string, unknown>} */ body) => {
    if (body.hotelId && body.hotelId !== config.expectedHotelId) throw new ApiError('再送データの施設IDが端末設定と違います', { retryable: false })
    return deps.api.post(path, { ...body, hotelId: config.expectedHotelId })
  } }
  if (deps.serverDryRun && config.reservationSnapshots) return { code: EXIT.CONFIG, message: '履歴送信は server-dry-run に対応していません。検証用施設で試してください' }
  const now = deps.now ?? new Date()
  const startedAt = now.toISOString()
  /** @type {string[]} */
  const failures = []
  /** @type {string[]} */
  const sent = []
  let queued = 0
  let offline = false

  // 期限切れの未送信データは、認証待ち・業務日付の確認・回線の確認で中断する前に消す。
  // 中断が続いても、端末にデータを残さない約束（最大 outboxMaxDays 日）を守るため
  /** @type {string[]} */
  const pendingOutbox = []
  if (!deps.serverDryRun) {
    // agent.lock を取った起動時なら .bin.tmp は書込中ではない。復号できるものは再送へ戻し、読めない期限切れだけ消す
    const expiry = now.getTime() - config.outboxMaxDays * 86_400_000
    const temporary = await outbox.cleanTemporary(expiry)
    for (const file of temporary.recovered) logger.info(`書き終わった未送信データを復旧しました（${file}）`)
    for (const file of temporary.removed) logger.warn(`書きかけの未送信データを消しました（${file}）`)
    for (const file of await outbox.list()) {
      const created = createdAtOf(file)
      if (!created || created.getTime() < expiry) {
        await outbox.remove(file)
        const message = created
          ? `${config.outboxMaxDays}日を過ぎて送れなかったデータを消しました（${file}）`
          : `期限を確認できない未送信データを消しました（${file}）`
        failures.push(message)
        logger.warn(message)
      } else {
        pendingOutbox.push(file)
      }
    }
  }

  const authWait = await readFile(join(config.stateDir, 'auth-required.json')).then(() => true, () => false)
  if (authWait) {
    const authMessage = 'TL_LINCOLN AUTH_REQUIRED: 二段階認証待ちです。取得・最新値の更新を中断しました。認証後に再取得してください'
    const message = failures.length > 0 ? `${authMessage} / ${failures.join('、')}` : authMessage
    if (!deps.serverDryRun) await sendReport({ ...deps, api, expectedHotelId: config.expectedHotelId }, { status: 'ABORTED', startedAt, finishedAt: new Date().toISOString(), message })
    return { code: EXIT.ABORTED, message }
  }

  // 1. 古い一時ファイルを消す（端末に残さない — 連携規約 第9条。当日中に消す）
  const maxAgeMs = config.maxSourceAgeHours * 3600_000
  for (const ds of config.datasets) {
    for (const file of await findFiles(config.workDir, ds.file)) {
      const info = await stat(file).catch(() => null)
      if (!deps.serverDryRun && !deps.keepSource && info && now.getTime() - info.mtimeMs > maxAgeMs) {
        await rm(file, { force: true })
        logger.warn(`古い CSV を消しました（${config.maxSourceAgeHours}時間を過ぎたもの）`, { file })
      }
    }
  }

  // 2. CSV を読んで変換する
  /** @type {{ ds: DatasetConfig, files: string[], payloads: Payload[] }[]} */
  const prepared = []
  let latestDailyDate = /** @type {string | null} */ (null)
  for (const ds of config.datasets) {
    const label = DATASETS[ds.kind].label
    let files = await findFiles(config.workDir, ds.file)
    // 前の晩に受け付けられず残った CSV が混ざると、取得日がそろわず今夜の分まで送れない。いちばん新しい日の分だけを使う
    if (ds.kind === 'reservations' && config.reservationSnapshots && files.length > 1) files = await newestDayFiles(files, logger)
    if (files.length === 0) {
      if (ds.required !== false) failures.push(`${label}の CSV（${ds.file}）がありません`)
      else logger.info(`${label}の CSV が無いので飛ばします`)
      continue
    }
    try {
      const snapshot = ds.kind === 'reservations' && config.reservationSnapshots
      const stamps = snapshot ? await Promise.all(files.map(f => stat(f))) : []
      const loaded = await loadDataset(ds, files)
      if (loaded.problems.length > 0) {
        failures.push(`${label}: 列の対応表が CSV と合いません（${loaded.problems.length}件）`)
        for (const p of loaded.problems) logger.error(p)
        continue
      }
      if (loaded.errors.length > 0) {
        failures.push(`${label}: 読めない値が ${loaded.errors.length} 件（送っていません）`)
        for (const e of loaded.errors.slice(0, 20)) logger.error(`${label}: ${e.file} の ${e.line} 行目「${e.field}」: ${e.reason}`)
        continue
      }
      if (ds.kind === 'daily-data') {
        latestDailyDate = loaded.rows.map((r) => /** @type {string} */ (r.date)).sort().at(-1) ?? null
      }
      const built = snapshot ? { payloads: /** @type {Payload[]} */ ([]), warnings: [] }
        : buildPayloads(loaded.rows, { kind: ds.kind, mode: ds.mode, window: ds.window }, now)
      if (ds.kind === 'reservations' && config.reservationSnapshots) {
        // DGAP exports fresh CSVs. A retry must not turn an old file into today's snapshot.
        const after = await Promise.all(files.map(f => stat(f)))
        if (after.some((a, i) => a.mtimeMs !== stamps[i].mtimeMs || a.size !== stamps[i].size)) throw new Error('読み取り中にCSVが更新されました')
        const captured = new Date(Math.min(...stamps.map(f => f.mtimeMs)))
        if (stamps.some(f => f.mtimeMs > +now + 300000 || +now - f.mtimeMs > maxAgeMs ||
          todayJst(f.mtime) !== todayJst(captured))) throw new Error('取得日・更新時刻を確認してください')
        const pastFrom = addDays(todayJst(captured), -(ds.window?.pastDays ?? 7))
        const monthStart = todayJst(captured).slice(0, 8) + '01'
        const stayFrom = pastFrom < monthStart ? pastFrom : monthStart
        const stayTo = addDays(todayJst(captured), ds.window?.futureDays ?? 365)
        const rows = loaded.rows.filter((r) => String(r.checkInDate) <= stayTo && addDays(String(r.checkInDate), Number(r.nights) - 1) >= stayFrom)
        if (loaded.rows.length && !rows.length) throw new Error('対象期間を確認してください')
        const chunks = snapshotChunks(rows)
        const runId = randomUUID(), expectedChunks = chunks.length
        built.payloads = Array.from({ length: expectedChunks }, (_, chunkIndex) => ({
          kind: 'reservations', rowCount: chunks[chunkIndex].length, note: '履歴の分割送信',
          path: '/api/v1/integrations/imports/reservation-snapshots',
          body: { runId, capturedAt: captured.toISOString(), stayFrom, stayTo, expectedChunks, chunkIndex, rows: chunks[chunkIndex] },
        }))
        built.payloads.push({ kind: 'reservations', rowCount: 0, note: '全件の確定', path: '/api/v1/integrations/imports/reservation-snapshots/commit', body: { runId, expectedRows: rows.length, complete: true, ...(deps.confirmLargeDrop ? { confirmLargeDrop: true } : {}) } })
      }
      if (ds.kind === 'site-controller-rates') {
        if (loaded.rows.length === 0 || loaded.rows.length > 401) throw new Error('TL料金データは1〜401日を1回で送ってください')
        if (files.length !== 1) throw Error('TLの取得ファイルが複数あります')
        const observation = checkObservation(config, loaded.observationText, loaded.rows, now)
        const dates = loaded.rows.map((r) => String(r.date)).sort()
        built.payloads = [{ kind: ds.kind, rowCount: loaded.rows.length, note: '料金変更画面の取得値', body: {
          ...observation, source: 'TL_LINCOLN', rateGroupCode: ds.rateGroupCode,
          roomTypeCode: ds.roomTypeCode ?? '', stayFrom: dates[0], stayTo: dates.at(-1), complete: true, rows: loaded.rows,
        } }]
      }
      for (const w of built.warnings) logger.warn(`${label}: ${w}`)
      logger.info(`${label}: ${loaded.rows.length}行を読みました（飛ばした行 ${loaded.skipped}、文字コード ${loaded.encodings.join('・')}）`)
      prepared.push({ ds, files, payloads: built.payloads })
    } catch (error) {
      failures.push(`${label}: ${error instanceof Error ? error.message : String(error)}`)
    }
  }

  // 3. 業務日付（夜間バッチが終わっているか）
  if (!deps.skipBusinessDate) {
    const bd = await checkBusinessDate(config.businessDate, { workDir: config.workDir, now, latestDailyDate })
    if (!bd.ok) {
      // 中断そのものとは別に、期限切れの未送信データを消した場合は報告へ残す
      const message = failures.length > 0 ? `${bd.message} / ${failures.join('、')}` : bd.message
      logger.warn(message)
      if (!deps.serverDryRun) await sendReport({ ...deps, api, expectedHotelId: config.expectedHotelId }, { status: 'ABORTED', startedAt, finishedAt: new Date().toISOString(), message })
      return { code: EXIT.ABORTED, message }
    }
    logger.info(bd.message)
  }

  // 4. 回線と鍵の確認。画面から取り直しを頼まれた OTA は、Codex が読めるようにファイルに書く
  try {
    const status = await api.status()
    if (status.hotelId !== config.expectedHotelId) throw new ApiError('接続先の施設IDが端末設定と一致しません。送信を停止しました', { retryable: false })
    logger.info(`レブストに接続しました（${status.hotelName}）`)
    await mkdir(config.stateDir, { recursive: true })
    await writeFile(join(config.stateDir, 'ota-refresh-requests.json'), JSON.stringify([...new Set([...(status.otaRefreshRequests ?? []), ...(status.otaScheduledChannels ?? [])])], null, 2))
  } catch (error) {
    if (error instanceof ApiError && !error.retryable) {
      const message = `レブストが受け付けません: ${error.message}（連携キー・IP 制限を確かめてください）`
      logger.error(message)
      return { code: EXIT.FAILED, message }
    }
    if (deps.serverDryRun) return { code: EXIT.FAILED, message: '接続確認に失敗したため試行を中止しました' }
    offline = true
    logger.warn(`レブストに接続できません。今回の分は暗号化してためます（${error instanceof Error ? error.message : String(error)}）`)
  }

  // 5. ためていたデータを古い順に送る（順番を守るため、1つ送れなければそこで止める）
  if (!offline && !deps.serverDryRun) {
    const completedBatches = new Set()
    for (const file of pendingOutbox) {
      let entry
      try {
        entry = await outbox.read(file)
      } catch {
        failures.push(`ためたデータを読めないため暗号化したまま残しました（連携キーを変えた可能性 — ${file}）`)
        continue
      }
      // 旧版でも送信元の施設を確認できない場合は自動補完しない。
      if (entry.body.hotelId !== config.expectedHotelId) {
        return { code: EXIT.FAILED, message: '未送信データの施設IDを照合できません。再送を停止しました' }
      }
      const batchId = batchIdOfBody(entry.body)
      // 完了が分かった分割取り込みの重複分は送らずに消す
      if (batchId && completedBatches.has(batchId)) {
        await outbox.remove(file)
        continue
      }
      try {
        const result = await api.post(entry.path, entry.body)
        logger.info('再送の受領確認', { result: summarizeResult(result) })
        // 202（分割の途中）・履歴送信の STAGING は受け付けられていても、確定するまで手元に残す。
        // 先に消すと、サーバー側の一時保存が消えたときに同じ論理取り込みを再構成できない
        if (batchId && result && typeof result === 'object' &&
          (typeof result.receivedChunks === 'number' || result.status === 'STAGING')) continue
        if (batchId) completedBatches.add(batchId)
        await outbox.remove(file)
        sent.push(`再送 ${entry.kind === 'runs' ? '実行の報告' : describe(entry)}`)
      } catch (error) {
        if (error instanceof ApiError && !error.retryable) {
          failures.push(`暗号化して保持中。再送が受け付けられませんでした（${entry.kind}）: ${error.message}`)
          continue
        }
        offline = true
        logger.warn('ためたデータの再送に失敗しました。次の実行で送り直します')
        break
      }
    }
    // 途中の chunk を残しているときも、確定した batch なら同じIDの分をまとめて消す
    if (completedBatches.size > 0) {
      for (const file of await outbox.list()) {
        const entry = await outbox.read(file).catch(() => null)
        const batchId = entry ? batchIdOfBody(entry.body) : null
        if (batchId && completedBatches.has(batchId)) await outbox.remove(file)
      }
    }
  }

  // 6. 今回の分を送る
  for (const { ds, files, payloads } of prepared) {
    const def = DATASETS[ds.kind]
    let datasetOk = true
    /** @param {Payload} payload */
    const queuePayload = async (payload) => {
      await outbox.put({ ...payload, body: { ...payload.body, hotelId: config.expectedHotelId }, path: payload.path ?? def.path, createdAt: new Date().toISOString() })
      queued++
    }
    /** @param {Payload} payload */
    const batchIdOf = (payload) => batchIdOfBody(payload.body)
    const recoveredBatches = new Set()
    for (const [payloadIndex, payload] of payloads.entries()) {
      const path = payload.path ?? def.path
      const pinnedBody = { ...payload.body, hotelId: config.expectedHotelId }
      // Older TL servers only accept complete=true. Fail closed on version mismatch.
      const body = deps.serverDryRun
        ? { ...pinnedBody, dryRun: true, ...(ds.kind === 'site-controller-rates' ? { complete: false } : {}) }
        : pinnedBody
      if (offline && !deps.serverDryRun) {
        await queuePayload(payload)
        continue
      }
      try {
        const result = await api.post(path, body)
        sent.push(describe(payload))
        logger.info(`送りました: ${describe(payload)}`, { result: summarizeResult(result) })
      } catch (error) {
        if (error instanceof ApiError && !error.retryable) {
          datasetOk = false
          const detail = error.errors.slice(0, 5).map((e) => `${e.field ?? ''} ${e.message ?? ''}`.trim()).join(' / ')
          failures.push(`${describe(payload)}: ${error.message}${detail ? `（${detail}）` : ''}`)
          logger.error(`受け付けられませんでした: ${describe(payload)}: ${error.message}`, { errors: error.errors.slice(0, 20) })
          continue
        }
        if (deps.serverDryRun) {
          datasetOk = false
          failures.push(`${describe(payload)}: ${error instanceof Error ? error.message : String(error)}`)
          continue
        }
        offline = true
        await queuePayload(payload)
        // 分割取り込みの途中で切れたときは、送り終わった前の chunk も一緒にためる。
        // サーバー側の一時保存が消えていても、再送で同じ論理取り込みを全部そろえられるようにするため
        const batchId = batchIdOf(payload)
        if (batchId && !recoveredBatches.has(batchId)) {
          recoveredBatches.add(batchId)
          for (const earlier of payloads.slice(0, payloadIndex)) {
            if (batchIdOf(earlier) === batchId) await queuePayload(earlier)
          }
        }
        logger.warn(`送れなかったのでためました: ${describe(payload)}`)
      }
    }
    // 送った（かためた）CSV は消す。受け付けられなかったものは、人が見られるよう残す（maxSourceAgeHours で消える）
    if (datasetOk && config.afterSend === 'delete' && !deps.keepSource && !deps.serverDryRun) {
      for (const file of files) await rm(file, { force: true })
    }
  }
  // 業務日付のファイルは、全部送れた（かためた）ときだけ消す。失敗したときに人がもう一度動かしても中断しないように
  if (config.businessDate.type === 'file' && failures.length === 0 && config.afterSend === 'delete' && !deps.keepSource && !deps.serverDryRun) {
    await rm(businessDateFilePath(config.businessDate.path, config.workDir), { force: true })
  }

  // 7. 報告
  const parts = []
  if (deps.serverDryRun) parts.push('試行（保存していません）')
  if (sent.length > 0) parts.push(`送信: ${sent.join('、')}`)
  if (queued > 0) parts.push(`回線が使えないため ${queued} 件をためました`)
  if (failures.length > 0) parts.push(`失敗: ${failures.join('、')}`)
  if (parts.length === 0) parts.push('送るデータがありませんでした')
  const waiting = offline && !deps.serverDryRun
  if (waiting && queued === 0) parts.push('受領確認待ち。回線の復旧後に再送してください')
  const status = failures.length > 0 ? 'FAILED' : waiting ? 'ABORTED' : 'SUCCEEDED'
  const message = parts.join(' / ')
  if (!deps.serverDryRun) await sendReport({ ...deps, api, expectedHotelId: config.expectedHotelId, offlineHint: offline }, { status, startedAt, finishedAt: new Date().toISOString(), message })
  if (failures.length > 0) logger.error(message)
  else logger.info(message)
  return { code: failures.length > 0 ? EXIT.FAILED : waiting ? EXIT.QUEUED : EXIT.OK, message }
}

/** 更新日（JST）がいちばん新しいファイルだけを返す。古いものは消さず、maxSourceAgeHours の後始末に任せる @param {string[]} files @param {Logger} logger */
async function newestDayFiles(files, logger) {
  const days = await Promise.all(files.map(async (file) => todayJst((await stat(file)).mtime)))
  const newest = [...days].sort().at(-1)
  const older = files.filter((_, i) => days[i] !== newest)
  if (older.length > 0) logger.warn(`前の日の予約明細の CSV が ${older.length} 件残っています。今回は ${newest} の分だけを送ります`)
  return files.filter((_, i) => days[i] === newest)
}

/** 取り込みの結果から、件数だけをログに残す（値は残さない） @param {unknown} result */
function summarizeResult(result) {
  if (!result || typeof result !== 'object') return null
  /** @type {Record<string, unknown>} */
  const out = {}
  for (const [k, v] of Object.entries(result)) {
    if (typeof v === 'number' || typeof v === 'boolean') out[k] = v
    if (k === 'receiptId' && typeof v === 'string' && /^c[a-z0-9]{24}$/.test(v)) out[k] = v
    if (k === 'receivedAt' && typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v)) out[k] = v
  }
  return out
}

/**
 * 実行の報告。送れなければためて、次に回線が戻ったときに送る
 * @param {{ api: Api, outbox: Outbox, logger: Logger, expectedHotelId: string, offlineHint?: boolean }} deps
 * @param {{ status: 'SUCCEEDED' | 'FAILED' | 'ABORTED', startedAt: string, finishedAt: string, message: string }} report
 */
async function sendReport(deps, report) {
  const body = { ...report, hotelId: deps.expectedHotelId, message: report.message.slice(0, 500) }
  if (!deps.offlineHint) {
    try {
      await deps.api.post('/api/v1/integrations/runs', body)
      return
    } catch (error) {
      if (error instanceof ApiError && !error.retryable) {
        deps.logger.error(`実行の報告が受け付けられませんでした: ${error.message}`)
        return
      }
    }
  }
  await deps.outbox.put({ kind: 'runs', path: '/api/v1/integrations/runs', body, rowCount: 0, note: '', createdAt: new Date().toISOString() })
}

/** @template T @param {T[]} rows @param {number} [limit] */
export function snapshotChunks(rows, limit = MAX_PAYLOAD_BYTES) {
  /** @type {T[][]} */
  const parts = [[]]
  let bytes = 0
  for (const row of rows) {
    const size = Buffer.byteLength(JSON.stringify(row), 'utf8') + 1
    if (size > limit) throw new Error('予約行が送信上限を超えました')
    if (bytes + size > limit || parts[parts.length - 1].length >= 10000) {
      parts.push([])
      bytes = 0
    }
    parts[parts.length - 1].push(row)
    bytes += size
  }
  if (parts.length > 24) throw new Error('予約の分割数が24件を超えました')
  return parts
}
