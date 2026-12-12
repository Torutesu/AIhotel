// @ts-check
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkMapping, convertRows } from '../src/convert.mjs'
import { DATASETS, buildPayloads, splitReservations, MAX_PAYLOAD_BYTES } from '../src/datasets.mjs'
import { parseCsv, toTable } from '../src/csv.mjs'

const fields = DATASETS.reservations.fields
const csv = [
  '予約番号,枝番,受付日,到着日,泊数,室数,大人,子供,室料,経路,区分,NS,状態,宿泊者氏名',
  '1001,1,2026/11/01,2026/12/24,2,1,2,1,"30,000",楽天,,0,本予約,山田',
  '1002,,2026/11/02,2026/12/25,1,2,4,,¥50000,直販,HU,1,本予約,佐藤',
  '1003,,2026/11/03,2026/12/26,1,1,2,,10000,じゃらん,,0,仮,鈴木',
].join('\n')
const table = toTable(parseCsv(csv), 1)
const columns = /** @type {Record<string, import('../src/convert.mjs').ColumnSpec>} */ ({
  reservationCode: { concat: ['予約番号', '枝番'], separator: '-' },
  bookedDate: '受付日',
  checkInDate: '到着日',
  nights: '泊数',
  rooms: '室数',
  guests: { sum: ['大人', '子供'] },
  revenue: '室料',
  channel: { column: '経路', map: { 楽天: 'RAKUTEN', 直販: 'DIRECT' }, default: 'OTHER' },
  usage: { column: '区分', map: { HU: 'HOUSE_USE', COMP: 'COMP' }, default: 'SALE' },
  noShow: 'NS',
})

test('対応表どおりに直し、対応表に無い列（氏名）は出さない', () => {
  assert.deepEqual(checkMapping(columns, table.headers, fields), [])
  const { rows, errors, skipped } = convertRows(table, columns, fields, [{ column: '状態', equals: ['仮'] }])
  assert.deepEqual(errors, [])
  assert.equal(skipped, 1)
  assert.deepEqual(rows[0], {
    reservationCode: '1001-1', bookedDate: '2026-11-01', checkInDate: '2026-12-24', nights: 2, rooms: 1,
    guests: 3, revenue: 30000, channel: 'RAKUTEN', usage: 'SALE', noShow: false,
  })
  assert.deepEqual(rows[1], {
    reservationCode: '1002', bookedDate: '2026-11-02', checkInDate: '2026-12-25', nights: 1, rooms: 2,
    guests: 4, revenue: 50000, channel: 'DIRECT', usage: 'HOUSE_USE', noShow: true,
  })
  assert.ok(!JSON.stringify(rows).includes('山田'))
})

test('個人情報の列・無い列・必須の抜けを設定の誤りにする', () => {
  const problems = checkMapping({ ...columns, channel: '宿泊者氏名', region: '国' }, table.headers, fields)
  assert.ok(problems.some((p) => p.includes('個人情報')))
  assert.ok(problems.some((p) => p.includes('「国」が CSV にありません')))
  // @ts-ignore nights を外したとき
  assert.ok(checkMapping(Object.fromEntries(Object.entries(columns).filter(([k]) => k !== 'nights')), table.headers, fields).some((p) => p.includes('nights')))
})

test('読めない値は行番号と項目だけを返す（値は出さない）', () => {
  const bad = toTable(parseCsv('受付日,到着日,泊数,室数\n2026/13/01,2026/12/01,1,a\n'), 1)
  const { rows, errors } = convertRows(bad, { bookedDate: '受付日', checkInDate: '到着日', nights: '泊数', rooms: '室数' }, fields)
  assert.equal(rows.length, 0)
  assert.deepEqual(errors.map((e) => [e.line, e.field]), [[2, 'bookedDate'], [2, 'rooms']])
})

test('対応表に無い値は default が無ければエラー', () => {
  const t = toTable(parseCsv('受付日,到着日,泊数,室数,区分\n2026/12/01,2026/12/02,1,1,XX\n'), 1)
  const { errors } = convertRows(t, { bookedDate: '受付日', checkInDate: '到着日', nights: '泊数', rooms: '室数', usage: { column: '区分', map: { HU: 'HOUSE_USE' } } }, fields)
  assert.equal(errors[0].field, 'usage')
})

/** @param {string} checkInDate @param {number} nights */
const r = (checkInDate, nights = 1) => ({ bookedDate: '2026-11-01', checkInDate, nights, rooms: 1 })

test('予約明細は62日以内の範囲に分け、境をまたぐ予約は両方に入れる', () => {
  const rows = [r('2026-12-05'), r('2027-02-07', 3), r('2027-03-01'), r('2026-01-01')]
  const { payloads, outside } = splitReservations(rows, { from: '2026-12-03', to: '2027-06-30', mode: 'replace' })
  assert.equal(outside, 1)
  for (const p of payloads) {
    const span = (Date.parse(/** @type {string} */ (p.body.stayTo)) - Date.parse(/** @type {string} */ (p.body.stayFrom))) / 86_400_000
    assert.ok(span <= 62)
  }
  const first = payloads[0]
  assert.equal(first.body.stayFrom, '2026-12-03')
  assert.equal(first.body.stayTo, '2027-02-02')
  // 2/7 から3泊（2/7〜2/9）は2つ目の範囲（2/3〜4/4）だけ
  assert.equal(payloads.filter((p) => /** @type {unknown[]} */ (p.body.rows).includes(rows[1])).length, 1)
  // 範囲の境（2/2→2/3）をまたぐ予約
  const crossing = { ...r('2027-02-01', 4), reservationCode: 'CROSS-1' }
  const split = splitReservations([crossing], { from: '2026-12-03', to: '2027-06-30', mode: 'upsert' })
  assert.equal(split.payloads.length, 2)
})

test('予約明細: replace で1範囲が10,000行を超えたら範囲を半分にする', () => {
  const rows = Array.from({ length: 12000 }, (_, i) => r(i % 2 === 0 ? '2026-12-10' : '2027-01-20'))
  const { payloads } = splitReservations(rows, { from: '2026-12-03', to: '2027-02-02', mode: 'replace' })
  assert.equal(payloads.length, 2)
  assert.ok(payloads.every((p) => p.rowCount <= 10000))
})

test('予約明細: 本文が10MBを超えるときは宿泊範囲を分ける', () => {
  const rows = Array.from({ length: 10000 }, (_, i) => {
    const date = new Date(Date.parse('2026-12-03T00:00:00Z') + (i % 60) * 86_400_000).toISOString().slice(0, 10)
    return {
      ...r(date),
      reservationCode: `R${i}-${'あ'.repeat(90)}`,
      channel: 'あ'.repeat(100),
      roomTypeCode: 'あ'.repeat(50),
      groupType: 'あ'.repeat(50),
      groupCode: 'あ'.repeat(100),
      market: 'あ'.repeat(50),
      source: 'あ'.repeat(50),
      region: 'あ'.repeat(50),
    }
  })
  const { payloads } = splitReservations(rows, { from: '2026-12-03', to: '2027-02-02', mode: 'upsert' })
  assert.ok(payloads.length > 1)
  assert.equal(payloads.reduce((sum, p) => sum + p.rowCount, 0), rows.length)
  for (const p of payloads) {
    assert.ok(p.rowCount <= DATASETS.reservations.maxRows)
    assert.ok(Buffer.byteLength(JSON.stringify(p.body), 'utf8') <= MAX_PAYLOAD_BYTES)
  }
})

test('予約明細: upsert の予約番号検査は送る範囲の行だけにする', () => {
  const rows = [
    { ...r('2026-12-10'), reservationCode: 'R-1' },
    r('2025-01-01'),
    { ...r('2025-01-02'), reservationCode: 'R-1' },
  ]
  const { payloads, outside } = splitReservations(rows, { from: '2026-12-10', to: '2026-12-10', mode: 'upsert' })
  assert.equal(outside, 2)
  assert.equal(payloads.length, 1)
})

test('予約明細: upsert では予約番号の抜けと重複を送る前に止める', () => {
  assert.throws(
    () => splitReservations([r('2026-12-10')], { from: '2026-12-10', to: '2026-12-10', mode: 'upsert' }),
    /全行に予約番号が要ります/
  )
  const rows = [
    { ...r('2026-12-10'), reservationCode: 'R-1' },
    { ...r('2026-12-11'), reservationCode: 'R-1' },
  ]
  assert.throws(
    () => splitReservations(rows, { from: '2026-12-10', to: '2026-12-11', mode: 'upsert' }),
    /重複しています/
  )
})

test('予約明細: 分かれた送信には同じ分割取り込みの印を付ける', () => {
  const rows = [
    { ...r('2026-12-09'), reservationCode: 'BATCH-A' },
    { ...r('2027-12-08'), reservationCode: 'BATCH-B' },
  ]
  const { payloads } = buildPayloads(rows, { kind: 'reservations' }, new Date('2026-12-09T00:00:00Z'))
  assert.ok(payloads.length > 1)
  const batches = payloads.map((p) => /** @type {Record<string, unknown>} */ (p.body.batch))
  assert.ok(batches.every((b) => b.id === batches[0].id))
  assert.deepEqual(batches.map((b) => b.chunkIndex), payloads.map((_, i) => i))
  assert.ok(batches.every((b) => b.chunkCount === payloads.length && b.stayFrom === '2026-12-02' && b.stayTo === '2027-12-09'))
})

test('予約明細: 境をまたぐ予約は分割取り込みで1回だけ送り、論理範囲を付ける', () => {
  const rows = [{ ...r('2027-01-30', 4), reservationCode: 'CROSS-ONCE' }]
  const { payloads } = buildPayloads(rows, { kind: 'reservations' }, new Date('2026-12-09T00:00:00Z'))
  assert.equal(payloads.reduce((sum, p) => sum + p.rowCount, 0), 1)
  assert.equal(payloads.length, 1)
  const batch = /** @type {Record<string, unknown>} */ (payloads[0].body.batch)
  assert.equal(batch.chunkCount, 1)
  assert.equal(batch.stayFrom, '2026-12-02')
  assert.equal(batch.stayTo, '2027-12-09')
})

test('受付日が今日より後なら送らない', () => {
  assert.throws(
    () => buildPayloads([{ ...r('2026-12-20'), bookedDate: '2026-12-11' }], { kind: 'reservations' }, new Date('2026-12-09T00:00:00Z')),
    /今日（2026-12-09）より後/
  )
})

test('実績は1,000行ずつ、OTB は取得日を付け、故障部屋は0件でも範囲を送る', () => {
  const now = new Date('2026-12-09T00:00:00Z')
  const daily = Array.from({ length: 1500 }, (_, i) => ({ date: '2026-12-01', soldRooms: i, totalRevenue: 0 }))
  assert.deepEqual(buildPayloads(daily, { kind: 'daily-data' }, now).payloads.map((p) => p.rowCount), [1000, 500])
  assert.equal(buildPayloads([{ stayDate: '2026-12-20', roomsBooked: null }], { kind: 'otb' }, now).payloads[0].body.capturedDate, '2026-12-09')
  const closures = buildPayloads([], { kind: 'room-closures', window: { pastDays: 0, futureDays: 30 } }, now).payloads
  assert.deepEqual(closures[0].body, { replaceFrom: '2026-12-09', replaceTo: '2027-01-08', rows: [] })
})
