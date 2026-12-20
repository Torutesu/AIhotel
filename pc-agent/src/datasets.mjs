// @ts-check
// 送るデータの種類ごとの項目と、受け口への分け方。項目は backend/src/lib/validators.ts の取り込みのスキーマの写し
// （docs/はいむるぶし_TAPのCSV項目.md）。サーバーでも同じ検証をするので、ここは「送る前に気づく」ためのもの
import { randomUUID } from 'node:crypto'
import { addDays, diffDays, todayJst } from './dates.mjs'

/** @typedef {import('./convert.mjs').FieldDef} FieldDef */

/** @type {Record<string, FieldDef>} */
const RESERVATION_FIELDS = {
  bookedDate: { type: 'date', required: true },
  checkInDate: { type: 'date', required: true },
  nights: { type: 'int', required: true, min: 1, max: 60 },
  rooms: { type: 'int', required: true, min: 1 },
  cancelledDate: { type: 'date', nullable: true },
  reservationCode: { type: 'string', maxLength: 100, nullable: true },
  guests: { type: 'int', min: 0, nullable: true },
  revenue: { type: 'number', min: 0, nullable: true },
  channel: { type: 'string', maxLength: 100, nullable: true },
  roomTypeCode: { type: 'string', maxLength: 50, nullable: true },
  segment: { type: 'string', enum: ['INDIVIDUAL', 'GROUP'] },
  groupType: { type: 'string', maxLength: 50, nullable: true },
  groupCode: { type: 'string', maxLength: 100, nullable: true },
  usage: { type: 'string', enum: ['SALE', 'COMP', 'HOUSE_USE'] },
  noShow: { type: 'bool' },
  market: { type: 'string', maxLength: 50, nullable: true },
  source: { type: 'string', maxLength: 50, nullable: true },
  region: { type: 'string', maxLength: 50, nullable: true },
}

/**
 * @typedef {{
 *   label: string,
 *   path: string,
 *   fields: Record<string, FieldDef>,
 *   maxRows: number,
 *   order: number,
 *   stale?: boolean,
 * }} DatasetKind
 */

/** @type {Record<string, DatasetKind>} */
export const DATASETS = {
  'site-controller-rates': {
    label: 'TLリンカーン料金ランク', path: '/api/v1/integrations/imports/site-controller-rates', order: 6, maxRows: 401,
    fields: {
      date: { type: 'date', required: true }, rankCode: { type: 'string', required: true, nullable: true, maxLength: 50 },
      price1P: { type: 'int', min: 0, nullable: true }, price2P: { type: 'int', min: 0, nullable: true }, price3P: { type: 'int', min: 0, nullable: true },
    },
  },
  'room-closures': {
    label: '故障部屋・販売停止',
    path: '/api/v1/integrations/imports/room-closures',
    order: 1,
    maxRows: 2000,
    fields: {
      externalCode: { type: 'string', required: true, maxLength: 100 },
      startDate: { type: 'date', required: true },
      endDate: { type: 'date', required: true },
      rooms: { type: 'int', required: true, min: 1 },
      kind: { type: 'string', enum: ['OUT_OF_ORDER', 'RENOVATION', 'CLOSED'] },
      roomTypeCode: { type: 'string', maxLength: 50, nullable: true },
      reason: { type: 'string', maxLength: 200, nullable: true },
    },
  },
  'daily-data': {
    label: '日次実績',
    path: '/api/v1/integrations/imports/daily-data',
    order: 2,
    maxRows: 1000,
    fields: {
      date: { type: 'date', required: true },
      soldRooms: { type: 'int', required: true, min: 0 },
      totalRevenue: { type: 'number', required: true, min: 0 },
      guests: { type: 'int', min: 0, nullable: true },
      availableRooms: { type: 'int', min: 0, nullable: true },
    },
  },
  'daily-room-data': {
    label: '部屋タイプ別の日次実績',
    path: '/api/v1/integrations/imports/daily-room-data',
    order: 3,
    maxRows: 1000,
    fields: {
      date: { type: 'date', required: true },
      roomTypeCode: { type: 'string', required: true, maxLength: 50 },
      priceRank: { type: 'int', min: 1, max: 100, nullable: true },
      price1P: { type: 'int', min: 0, nullable: true },
      price2P: { type: 'int', min: 0, nullable: true },
      price3P: { type: 'int', min: 0, nullable: true },
      soldRooms: { type: 'int', min: 0, nullable: true },
      revenue: { type: 'number', min: 0, nullable: true },
    },
  },
  'ota-channel-data': {
    label: 'チャネル別の日次実績',
    path: '/api/v1/integrations/imports/ota-channel-data',
    order: 3,
    maxRows: 5000,
    fields: {
      date: { type: 'date', required: true },
      channel: { type: 'string', required: true, maxLength: 100 },
      roomsSold: { type: 'int', min: 0, nullable: true },
      revenue: { type: 'number', min: 0, nullable: true },
      campaignFlag: { type: 'bool' },
    },
  },
  reservations: {
    label: '予約明細',
    path: '/api/v1/integrations/imports/reservations',
    order: 4,
    maxRows: 10000,
    fields: RESERVATION_FIELDS,
  },
  otb: {
    label: 'その時点の予約数（OTB）',
    path: '/api/v1/integrations/imports/otb',
    order: 5,
    maxRows: 1000,
    fields: {
      stayDate: { type: 'date', required: true },
      // 空は「データ無し」（0室と分ける — P2-3）
      roomsBooked: { type: 'int', min: 0, nullable: true },
    },
  },
  groups: {
    label: '団体',
    path: '/api/v1/integrations/imports/groups',
    order: 6,
    maxRows: 2000,
    fields: {
      code: { type: 'string', required: true, maxLength: 100 },
      name: { type: 'string', required: true, maxLength: 200 },
      stayStartDate: { type: 'date', required: true },
      stayEndDate: { type: 'date', required: true },
      rooms: { type: 'int', required: true, min: 0, max: 10000 },
      guests: { type: 'int', min: 0, nullable: true },
      groupType: { type: 'string', maxLength: 50, nullable: true },
      agent: { type: 'string', maxLength: 100, nullable: true },
      certainty: { type: 'int', min: 0, max: 100, nullable: true },
      washRate: { type: 'number', min: 0, max: 1, nullable: true },
      status: { type: 'string', enum: ['tentative', 'confirmed', 'cancelled'] },
    },
  },
  'booking-curve': {
    label: '過去の予約積上',
    path: '/api/v1/integrations/imports/booking-curve',
    order: 7,
    maxRows: 5000,
    fields: {
      stayDate: { type: 'date', required: true },
      daysBefore: { type: 'int', min: 0, nullable: true },
      capturedDate: { type: 'date', nullable: true },
      roomsBooked: { type: 'int', required: true, min: 0 },
    },
  },
  'competitor-prices': {
    label: '競合価格',
    path: '/api/v1/integrations/imports/competitor-prices',
    order: 8,
    maxRows: 5000,
    fields: {
      competitorName: { type: 'string', required: true, maxLength: 200 },
      date: { type: 'date', required: true },
      price1P: { type: 'int', min: 1, max: 10_000_000, nullable: true },
      price2P: { type: 'int', min: 1, max: 10_000_000, nullable: true },
      price3P: { type: 'int', min: 1, max: 10_000_000, nullable: true },
      soldOut: { type: 'bool' },
      source: { type: 'string', enum: ['rakuten', 'jalan', 'ikkyu', 'expedia', 'agoda', 'booking', 'tripcom', 'official', 'manual'] },
      observedAt: { type: 'dateTime' },
    },
  },
  'review-scores': {
    label: '口コミ評価点',
    path: '/api/v1/integrations/imports/review-scores',
    order: 8,
    maxRows: 1000,
    fields: {
      capturedDate: { type: 'date', required: true },
      source: { type: 'string', required: true, maxLength: 100 },
      score: { type: 'number', required: true, min: 1, max: 5 },
      reviewCount: { type: 'int', min: 0, nullable: true },
    },
  },
}

/** 予約明細の1回の範囲（stayTo − stayFrom の日数。サーバーは62日まで） */
export const RESERVATION_RANGE_DAYS = 61

/** サーバーの10MB未満に収めるための送信本文の目安（ envelope とサーバー側の解釈差の余裕を残す） */
export const MAX_PAYLOAD_BYTES = 9 * 1024 * 1024

/** 分割取り込みの最大数・行数（backend/src/lib/validators.ts と同じ） */
export const MAX_RESERVATION_BATCH_COUNT = 32
export const MAX_RESERVATION_BATCH_ROWS = 70000

/** @param {unknown} value */
const utf8JsonBytes = (value) => Buffer.byteLength(JSON.stringify(value), 'utf8')

/**
 * @typedef {{ kind: string, body: Record<string, unknown>, rowCount: number, path?: string, note: string }} Payload
 */

/** @param {unknown[]} list @param {number} size */
function chunk(list, size) {
  const out = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

/**
 * 同じ宿泊日を別の送信に分けない。部屋タイプ別の実績は、サーバーが保存済みを含めた日付合計で室数を検証するため、
 * 1日の修正が別々に届くと増やす側だけ先に確かめられてしまう
 * @param {Record<string, unknown>[]} rows @param {number} size @param {string} label
 */
function chunkByDate(rows, size, label) {
  /** @type {Map<string, Record<string, unknown>[]>} */
  const groups = new Map()
  for (const row of rows) {
    const date = /** @type {string} */ (row.date)
    const group = groups.get(date) ?? []
    group.push(row)
    groups.set(date, group)
    if (group.length > size) throw new Error(`${label}の ${date} は ${group.length} 行あり、1回に送れる ${size} 行を超えています`)
  }
  const out = []
  /** @type {Record<string, unknown>[]} */
  let current = []
  for (const group of groups.values()) {
    if (current.length + group.length > size) {
      out.push(current)
      current = []
    }
    current.push(...group)
  }
  if (current.length > 0) out.push(current)
  return out
}

/**
 * 予約が範囲 [from, to] の泊にかかるか
 * @param {Record<string, unknown>} row @param {string} from @param {string} to
 */
function overlaps(row, from, to) {
  const checkIn = /** @type {string} */ (row.checkInDate)
  const lastNight = addDays(checkIn, Number(row.nights) - 1)
  return checkIn <= to && lastNight >= from
}

/**
 * 予約明細を、62日以内・10,000行以内・本文9MiB以内の範囲ごとに分ける。
 * replace のときは範囲にかかる予約をすべて含める必要があるので、範囲の境をまたぐ予約は両方に入れる
 * @param {Record<string, unknown>[]} rows
 * @param {{ from: string, to: string, mode: 'replace' | 'upsert' }} opts
 * @returns {{ payloads: Payload[], outside: number }}
 */
export function splitReservations(rows, opts) {
  const inWindow = rows.filter((r) => overlaps(r, opts.from, opts.to))
  if (opts.mode === 'upsert') {
    const codes = new Set()
    for (const row of inWindow) {
      const code = row.reservationCode
      if (typeof code !== 'string' || code.length === 0) throw new Error('予約番号で更新する取り込みでは、全行に予約番号が要ります')
      if (codes.has(code)) throw new Error(`予約番号 ${code} が重複しています。予約番号で更新する取り込みでは同じ番号は1行だけです`)
      codes.add(code)
    }
  }
  /** @type {Payload[]} */
  const payloads = []

  /** @param {string} from @param {string} to */
  const add = (from, to) => {
    const part = inWindow.filter((r) => overlaps(r, from, to))
    // 取消済みの予約も取消日つきで送るので、0件の範囲は本当に予約が無い（全体が0件のときは buildPayloads で1件の空batchを作る）
    if (part.length === 0) return
    const overRows = part.length > DATASETS.reservations.maxRows
    const overBytes = utf8JsonBytes({ mode: opts.mode, stayFrom: from, stayTo: to, rows: part }) > MAX_PAYLOAD_BYTES - 1024
    if (overRows || overBytes) {
      const span = diffDays(from, to)
      if (span === 0) {
        // 1日だけでも upsert は行を分割できる。全体を同じ batch で一度だけ確定する。
        if (opts.mode === 'upsert') {
          /** @param {Record<string, unknown>[]} subset */
          const sendPart = (subset) => {
            const body = { mode: opts.mode, stayFrom: from, stayTo: to, rows: subset }
            if (subset.length <= DATASETS.reservations.maxRows && utf8JsonBytes(body) <= MAX_PAYLOAD_BYTES - 1024) {
              payloads.push({ kind: 'reservations', body, rowCount: subset.length, note: from })
              return
            }
            if (subset.length === 1) throw new Error('予約1行が本文サイズの上限を超えています')
            const half = Math.floor(subset.length / 2)
            sendPart(subset.slice(0, half))
            sendPart(subset.slice(half))
          }
          sendPart(part)
          return
        }
        if (overRows) throw new Error(`${from} の泊にかかる予約が ${DATASETS.reservations.maxRows} 件を超えています`)
        throw new Error(`${from} の泊にかかる予約の本文が大きすぎます。サーバーの上限を超えるため、送る期間を分けてください`)
      }
      const mid = addDays(from, Math.floor(span / 2))
      add(from, mid)
      add(addDays(mid, 1), to)
      return
    }
    payloads.push({
      kind: 'reservations',
      body: { mode: opts.mode, stayFrom: from, stayTo: to, rows: part },
      rowCount: part.length,
      note: `${from}〜${to}`,
    })
  }
  for (let from = opts.from; from <= opts.to; from = addDays(from, RESERVATION_RANGE_DAYS + 1)) {
    const end = addDays(from, RESERVATION_RANGE_DAYS)
    add(from, end < opts.to ? end : opts.to)
  }
  return { payloads, outside: rows.length - inWindow.length }
}

/**
 * @typedef {{
 *   kind: string,
 *   mode?: 'replace' | 'upsert',
 *   window?: { pastDays?: number, futureDays?: number },
 *   capturedDate?: string,
 * }} PayloadOptions
 */


/**
 * 範囲の境をまたぐ予約は splitReservations の時点では両方に入る。
 * batch つきでサーバーが結合して確定するときは1回でよいので、同じ行オブジェクトは先のpayloadだけに残す
 * @param {Payload[]} payloads
 * @returns {Payload[]}
 */
function rowsOnlyOnce(payloads) {
  const sent = new Set()
  return payloads.map((payload) => {
    const rows = /** @type {Record<string, unknown>[]} */ (payload.body.rows).filter((row) => {
      if (sent.has(row)) return false
      sent.add(row)
      return true
    })
    return { ...payload, body: { ...payload.body, rows }, rowCount: rows.length }
  }).filter((payload) => payload.rowCount > 0)
}

/**
 * 変換した行を受け口へ送る単位に分ける
 * @param {Record<string, unknown>[]} rows
 * @param {PayloadOptions} opts
 * @param {Date} [now]
 * @returns {{ payloads: Payload[], warnings: string[] }}
 */
export function buildPayloads(rows, opts, now = new Date()) {
  const def = DATASETS[opts.kind]
  if (!def) throw new Error(`知らない種類です: ${opts.kind}`)
  const today = todayJst(now)
  /** @type {string[]} */
  const warnings = []

  if (opts.kind === 'reservations') {
    const from = addDays(today, -(opts.window?.pastDays ?? 7))
    const to = addDays(today, opts.window?.futureDays ?? 365)
    const future = rows.filter((r) => /** @type {string} */ (r.bookedDate) > today || (r.cancelledDate && /** @type {string} */ (r.cancelledDate) > today))
    if (future.length > 0) throw new Error(`受付日・取消日が今日（${today}）より後の予約が ${future.length} 件あります。PC の日付か CSV の列を確かめてください`)
    const { payloads: splitPayloads, outside } = splitReservations(rows, { from, to, mode: opts.mode ?? 'upsert' })
    let payloads = rowsOnlyOnce(splitPayloads)
    if (payloads.length === 0 && rows.length === 0) {
      // 「この取得範囲に予約が無い」ことも結果として送る。送らないと、予約が無い正常な日と送信漏れを区別できない
      const firstEnd = addDays(from, RESERVATION_RANGE_DAYS)
      const stayTo = firstEnd < to ? firstEnd : to
      payloads = [{ kind: 'reservations', body: { mode: opts.mode ?? 'upsert', stayFrom: from, stayTo, rows: [] }, rowCount: 0, note: `${from}〜${stayTo}` }]
    }
    const batchRows = payloads.reduce((sum, payload) => sum + payload.rowCount, 0)
    if (batchRows > MAX_RESERVATION_BATCH_ROWS) {
      throw new Error(`予約明細が ${batchRows} 行あります。サーバーで1回に確定できるのは ${MAX_RESERVATION_BATCH_ROWS} 行までです。送る期間を分けてください`)
    }
    if (payloads.length > MAX_RESERVATION_BATCH_COUNT) {
      throw new Error(`予約明細が ${payloads.length} 件に分かれました。サーバーで1回に確定できるのは ${MAX_RESERVATION_BATCH_COUNT} 件までです。送る期間を分けてください`)
    }
    if (payloads.length > 0) {
      // 予約明細は常に、分割前の取得範囲全体を1回の論理取り込みとして確定する（transactional import — P0-5）
      const batch = { id: randomUUID(), chunkCount: payloads.length, stayFrom: from, stayTo: to }
      payloads.forEach((payload, index) => {
        payload.body.batch = { ...batch, chunkIndex: index }
      })
    }
    if (outside > 0) warnings.push(`範囲（${from}〜${to}）の外の予約 ${outside} 件は送りません`)
    return { payloads, warnings }
  }

  if (opts.kind === 'room-closures') {
    if (rows.length > def.maxRows) throw new Error(`故障部屋は1回に ${def.maxRows} 件までです`)
    const replaceFrom = addDays(today, -(opts.window?.pastDays ?? 7))
    const replaceTo = addDays(today, opts.window?.futureDays ?? 365)
    // 0件でも送る（PMS で全部解除されたとき、範囲の登録を消す）
    return { payloads: [{ kind: opts.kind, body: { replaceFrom, replaceTo, rows }, rowCount: rows.length, note: `${replaceFrom}〜${replaceTo}` }], warnings }
  }

  // 競合価格の CSV に取得日時が無ければ、この実行で読んだ時刻を入れる。
  // 回線断のあとに同じ本文を再送しても、古い価格が届いた日の新しい観測に見えないようにする
  const rowsForPayload = opts.kind === 'competitor-prices'
    ? rows.map((r) => (r.observedAt ? r : { ...r, observedAt: now.toISOString() }))
    : rows

  if (rowsForPayload.length === 0) return { payloads: [], warnings: [`${def.label}の送る行がありません`] }

  if (opts.kind === 'daily-room-data') {
    const future = rowsForPayload.filter((r) => /** @type {string} */ (r.date) > today)
    if (future.length > 0) throw new Error(`日付が今日（${today}）より後の部屋タイプ別実績が ${future.length} 件あります。PC の日付か CSV の列を確かめてください`)
    const sameDay = rowsForPayload.filter((r) => /** @type {string} */ (r.date) === today)
    if (sameDay.length > 0) warnings.push(`当日の部屋タイプ別実績 ${sameDay.length} 件があります（前日までの実績を送る想定です）`)
  }

  if (opts.kind === 'ota-channel-data') {
    const future = rowsForPayload.filter((r) => /** @type {string} */ (r.date) > today)
    if (future.length > 0) throw new Error(`日付が今日（${today}）より後のチャネル別実績が ${future.length} 件あります。PC の日付か CSV の列を確かめてください`)
  }

  if (opts.kind === 'daily-data') {
    const future = rowsForPayload.filter((r) => /** @type {string} */ (r.date) > today)
    if (future.length > 0) throw new Error(`日付が今日（${today}）より後の実績が ${future.length} 件あります。PC の日付か CSV の列を確かめてください`)
    const sameDay = rowsForPayload.filter((r) => /** @type {string} */ (r.date) === today)
    if (sameDay.length > 0) warnings.push(`当日の実績 ${sameDay.length} 件があります（前日までの実績を送る想定です）`)
  }

  if (opts.kind === 'ota-channel-data') {
    const sameDayOrFuture = rowsForPayload.filter((r) => /** @type {string} */ (r.date) >= today)
    if (sameDayOrFuture.length > 0) warnings.push(`今日以降の日付の実績 ${sameDayOrFuture.length} 件があります（前日までの実績を送る想定です）`)
  }

  if (opts.kind === 'booking-curve') {
    let both = 0
    let missing = 0
    let afterStay = 0
    let tooFar = 0
    let future = 0
    for (const row of rows) {
      const stayDate = /** @type {string} */ (row.stayDate)
      const hasDaysBefore = row.daysBefore != null
      const capturedDate = typeof row.capturedDate === 'string' && row.capturedDate !== '' ? row.capturedDate : null
      if (hasDaysBefore && capturedDate) {
        both++
        continue
      }
      if (!hasDaysBefore && !capturedDate) {
        missing++
        continue
      }
      /** @type {number} */
      let daysBefore
      if (hasDaysBefore) daysBefore = Number(row.daysBefore)
      else if (capturedDate) daysBefore = diffDays(capturedDate, stayDate)
      else continue
      if (daysBefore < 0) afterStay++
      if (daysBefore > 540) tooFar++
      if (daysBefore >= 0 && addDays(stayDate, -daysBefore) > today) future++
    }
    const problems = []
    if (both > 0) problems.push(`残日数と取得日の両方がある行が ${both} 件`)
    if (missing > 0) problems.push(`残日数も取得日も無い行が ${missing} 件`)
    if (afterStay > 0) problems.push(`取得日が宿泊日より後の行が ${afterStay} 件`)
    if (tooFar > 0) problems.push(`残日数が540日を超える行が ${tooFar} 件`)
    if (future > 0) problems.push(`取得日が今日（${today}）より後になる行が ${future} 件`)
    if (problems.length > 0) throw new Error(`過去の予約積上が正しくありません: ${problems.join('、')}。CSV の列を確かめてください`)
  }

  /** @type {Record<string, unknown>} */
  const extra = {}
  if (opts.kind === 'otb') extra.capturedDate = opts.capturedDate ?? today
  const parts = opts.kind === 'daily-room-data' ? chunkByDate(rowsForPayload, def.maxRows, def.label) : chunk(rowsForPayload, def.maxRows)

  if (opts.kind === 'daily-room-data') {
    const metrics = ['priceRank', 'price1P', 'price2P', 'price3P', 'soldRooms', 'revenue']
    // 列があって空なら null（消す）の修正なので、項目が row に載っているかで見る。
    // 新規行として実績が足りるかは、保存済みの値を見られるサーバー側で判定する
    const empty = rowsForPayload.filter((row) => !metrics.some((key) => key in row))
    if (empty.length > 0) throw new Error(`部屋タイプ別の実績で、料金ランク・人数別料金・販売室数・室料売上のどれも無い行が ${empty.length} 件あります`)
  }

  if (opts.kind === 'ota-channel-data') {
    const metrics = ['roomsSold', 'revenue', 'campaignFlag']
    // 列があって空なら null（消す）または false の修正なので、項目が row に載っているかで見る。
    // 新規行として実績が足りるかは、保存済みの値を見られるサーバー側で判定する
    const empty = rowsForPayload.filter((row) => !metrics.some((key) => key in row))
    if (empty.length > 0) throw new Error(`チャネル別の実績で、販売室数・室料売上・販促のどれも無い行が ${empty.length} 件あります`)
  }

  return {
    payloads: parts.map((part, i, all) => ({
      kind: opts.kind,
      body: { ...extra, rows: part },
      rowCount: part.length,
      note: all.length > 1 ? `${i + 1}/${all.length}` : '',
    })),
    warnings,
  }
}
