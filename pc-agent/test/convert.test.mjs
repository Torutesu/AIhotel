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

test('列番号で個人情報の列を指しても設定の誤りにする', () => {
  assert.deepEqual(checkMapping({ ...columns, channel: '#10' }, table.headers, fields), [])
  const problems = checkMapping({ ...columns, channel: '#14' }, table.headers, fields)
  assert.ok(problems.some((p) => p.includes('個人情報') && p.includes('#14') && p.includes('宿泊者氏名')))
})

test('同じ見出しが複数ある列を名前で指したら設定の誤りにする', () => {
  const duplicated = toTable(parseCsv('受付日,受付日,到着日,泊数,室数\n2026/12/01,2026/12/01,2026/12/02,1,1\n'), 1)
  const problems = checkMapping({ bookedDate: '受付日', checkInDate: '到着日', nights: '泊数', rooms: '室数' }, duplicated.headers, fields)
  assert.ok(problems.some((p) => p.includes('受付日') && p.includes('複数')))
  assert.deepEqual(checkMapping({ bookedDate: '#1', checkInDate: '到着日', nights: '泊数', rooms: '室数' }, duplicated.headers, fields), [])
})

test('送らない条件の列が無ければ設定の誤りにする', () => {
  const withoutStatus = toTable(parseCsv('受付日,到着日,泊数,室数\n2026/12/01,2026/12/02,1,1\n'), 1)
  const mapping = { bookedDate: '受付日', checkInDate: '到着日', nights: '泊数', rooms: '室数' }
  const problems = checkMapping(mapping, withoutStatus.headers, fields, [{ column: '状態', equals: ['仮'] }])
  assert.ok(problems.some((p) => p.includes('送らない条件') && p.includes('状態') && p.includes('ありません')))
  assert.deepEqual(checkMapping(mapping, table.headers, fields, [{ column: '状態', equals: ['仮'] }]), [])
  // 送らない条件に使うだけで送信項目にはしない列は、個人情報の見出しでも列の存在だけ確かめる
  assert.deepEqual(checkMapping(mapping, table.headers, fields, [{ column: '宿泊者氏名', equals: ['テスト'] }]), [])
})

test('読めない値は行番号と項目だけを返す（値は出さない）', () => {
  const bad = toTable(parseCsv('受付日,到着日,泊数,室数\n2026/13/01,2026/12/01,1,a\n'), 1)
  const { rows, errors } = convertRows(bad, { bookedDate: '受付日', checkInDate: '到着日', nights: '泊数', rooms: '室数' }, fields)
  assert.equal(rows.length, 0)
  assert.deepEqual(errors.map((e) => [e.line, e.field]), [[2, 'bookedDate'], [2, 'rooms']])
})

test('対応表に無い値は default が無ければエラー', () => {
  const t = toTable(parseCsv('受付日,到着日,泊数,室数,区分\n2026/12/01,2026/12/02,1,1,XX\n'), 1)
  const { errors } = convertRows(table, { bookedDate: '受付日', checkInDate: '到着日', nights: '泊数', rooms: '室数', usage: { column: '区分', map: { HU: 'HOUSE_USE' } } }, fields)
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

test('予約明細: 取得範囲に0件でも分割取り込みとして送る', () => {
  const { payloads } = buildPayloads([], { kind: 'reservations' }, new Date('2026-12-09T00:00:00Z'))
  assert.equal(payloads.length, 1)
  assert.equal(payloads[0].rowCount, 0)
  assert.deepEqual(payloads[0].body.rows, [])
  const batch = /** @type {Record<string, unknown>} */ (payloads[0].body.batch)
  assert.equal(batch.chunkCount, 1)
  assert.equal(batch.chunkIndex, 0)
  assert.equal(batch.stayFrom, '2026-12-02')
  assert.equal(batch.stayTo, '2027-12-09')
})

test('予約明細: 範囲外の行だけなら空の replace を送らない', () => {
  const rows = [r('2025-01-01')]
  const { payloads, warnings } = buildPayloads(rows, { kind: 'reservations', mode: 'replace' }, new Date('2026-12-09T00:00:00Z'))
  assert.equal(payloads.length, 0)
  assert.ok(warnings.some((w) => w.includes('範囲')))
})

test('受付日が今日より後なら送らない', () => {
  assert.throws(
    () => buildPayloads([{ ...r('2026-12-20'), bookedDate: '2026-12-11' }], { kind: 'reservations' }, new Date('2026-12-09T00:00:00Z')),
    /今日（2026-12-09）より後/
  )
})

test('過去の予約積上: 未来の取得日・残日数と取得日の両方指定は送らない', () => {
  const now = new Date('2026-12-09T00:00:00Z')
  assert.throws(
    () => buildPayloads([{ stayDate: '2026-12-20', daysBefore: 5, roomsBooked: 1 }], { kind: 'booking-curve' }, now),
    /取得日が今日（2026-12-09）より後/
  )
  assert.throws(
    () => buildPayloads([{ stayDate: '2026-12-20', daysBefore: 20, capturedDate: '2026-11-30', roomsBooked: 1 }], { kind: 'booking-curve' }, now),
    /残日数と取得日の両方/
  )
  assert.equal(
    buildPayloads([{ stayDate: '2026-12-20', capturedDate: '2026-12-09', roomsBooked: 1 }], { kind: 'booking-curve' }, now).payloads.length,
    1
  )
})

test('未来の日付の実績は送らない（当日は夜間処理の可能性があるため警告だけ）', () => {
  const now = new Date('2026-12-09T00:00:00Z')
  assert.throws(
    () => buildPayloads([{ date: '2026-12-10', soldRooms: 1, totalRevenue: 1 }], { kind: 'daily-data' }, now),
    /今日（2026-12-09）より後/
  )
  const sameDay = buildPayloads([{ date: '2026-12-09', soldRooms: 1, totalRevenue: 1 }], { kind: 'daily-data' }, now)
  assert.equal(sameDay.warnings[0], '当日の実績 1 件があります（前日までの実績を送る想定です）')
})

test('実績は1,000行ずつ、OTB は取得日を付け、故障部屋は0件でも範囲を送る', () => {
  const now = new Date('2026-12-09T00:00:00Z')
  const daily = Array.from({ length: 1500 }, (_, i) => ({ date: '2026-12-01', soldRooms: i, totalRevenue: 0 }))
  assert.deepEqual(buildPayloads(daily, { kind: 'daily-data' }, now).payloads.map((p) => p.rowCount), [1000, 500])
  assert.equal(buildPayloads([{ stayDate: '2026-12-20', roomsBooked: null }], { kind: 'otb' }, now).payloads[0].body.capturedDate, '2026-12-09')
  const closures = buildPayloads([], { kind: 'room-closures', window: { pastDays: 0, futureDays: 30 } }, now).payloads
  assert.deepEqual(closures[0].body, { replaceFrom: '2026-12-09', replaceTo: '2027-01-08', rows: [] })
})

test('団体種別を保持し、旧設定の既定値でも不明を個人扱いしない', () => {
  const source = toTable(parseCsv(['区分,種別','個人,','団体,研修','不明,','個人,研修'].join('\n')), 1)
  const result = convertRows(source, {
    segment: { column: '区分', map: { 個人: 'INDIVIDUAL', 団体: 'GROUP' }, default: 'INDIVIDUAL' },
    groupType: '種別',
  }, fields)
  assert.deepEqual(result.rows, [
    { segment: 'INDIVIDUAL', groupType: null },
    { segment: 'GROUP', groupType: '研修' },
    { groupType: null },
  ])
  assert.equal(result.errors.length, 1)
  assert.equal(result.errors[0].field, 'segment')
})


test('短いOTB行は予約室数を null のまま送る', () => {
  const shortOtb = {
    headers: ['宿泊日', '予約室数'],
    records: [{ cells: ['2026/12/20'], line: 2 }],
  }
  const { rows, errors } = convertRows(shortOtb, { stayDate: '宿泊日', roomsBooked: '予約室数' }, DATASETS.otb.fields)
  assert.deepEqual(errors, [])
  assert.deepEqual(rows, [{ stayDate: '2026-12-20', roomsBooked: null }])
})

test('予約の用途列が短く終わって default が無ければエラーにする', () => {
  const shortReservation = {
    headers: ['受付日', '到着日', '泊数', '室数', '区分'],
    records: [{ cells: ['2026/12/01', '2026/12/02', '1', '1'], line: 2 }],
  }
  const { rows, errors } = convertRows(
    shortReservation,
    { bookedDate: '受付日', checkInDate: '到着日', nights: '泊数', rooms: '室数', usage: { column: '区分', map: { HU: 'HOUSE_USE' } } },
    DATASETS.reservations.fields
  )
  assert.deepEqual(rows, [])
  assert.equal(errors[0].field, 'usage')
})

test('部屋タイプ別の実績で未来の日付は送らない', () => {
  assert.throws(
    () => buildPayloads([{ date: '2026-12-10', roomTypeCode: 'STD', soldRooms: 10 }], { kind: 'daily-room-data' }, new Date('2026-12-09T00:00:00Z')),
    /今日（2026-12-09）より後/
  )
})

test('部屋タイプ別の実績は1,000行ずつ送り、空の任意項目は null にする', () => {
  const t = toTable(parseCsv('宿泊日,部屋タイプ,ランク,販売室数\n2026/12/01,STD,,30\n'), 1)
  const { rows, errors } = convertRows(t, { date: '宿泊日', roomTypeCode: '部屋タイプ', priceRank: 'ランク', soldRooms: '販売室数' }, DATASETS['daily-room-data'].fields, [], true)
  assert.deepEqual(errors, [])
  assert.deepEqual(rows, [{ date: '2026-12-01', roomTypeCode: 'STD', priceRank: null, soldRooms: 30 }])

  const many = [
    ...Array.from({ length: 999 }, () => rows[0]),
    ...Array.from({ length: 999 }, () => ({ ...rows[0], date: '2026-12-02' })),
  ]
  const { payloads } = buildPayloads(many, { kind: 'daily-room-data' }, new Date('2026-12-09T00:00:00Z'))
  assert.deepEqual(payloads.map((p) => p.rowCount), [999, 999])
  assert.equal(payloads[0].kind, 'daily-room-data')
  for (const payload of payloads) {
    const dates = new Set(/** @type {Array<{ date: string }>} */ (payload.body.rows).map((row) => row.date))
    assert.equal(dates.size, 1)
  }
  assert.throws(
    () => buildPayloads(Array.from({ length: 1001 }, () => rows[0]), { kind: 'daily-room-data' }, new Date('2026-12-09T00:00:00Z')),
    /1回に送れる 1000 行を超えています/
  )
})

test('部屋タイプ別の実績は行が短く終わった任意列を送らず、末尾カンマは null にする', () => {
  const table = {
    headers: ['宿泊日', '部屋タイプ', '販売室数', 'ランク'],
    records: [
      { cells: ['2026/12/01', 'STD', '30'], line: 2 },
      { cells: ['2026/12/01', 'STD', '30', ''], line: 3 },
    ],
  }
  const { rows, errors } = convertRows(table, { date: '宿泊日', roomTypeCode: '部屋タイプ', soldRooms: '販売室数', priceRank: 'ランク' }, DATASETS['daily-room-data'].fields, [], true)
  assert.deepEqual(errors, [])
  assert.deepEqual(rows, [
    { date: '2026-12-01', roomTypeCode: 'STD', soldRooms: 30 },
    { date: '2026-12-01', roomTypeCode: 'STD', soldRooms: 30, priceRank: null },
  ])
  assert.equal(Object.hasOwn(rows[0], 'priceRank'), false)

  const objectMapped = convertRows(table, { date: '宿泊日', roomTypeCode: '部屋タイプ', soldRooms: '販売室数', priceRank: { column: 'ランク' } }, DATASETS['daily-room-data'].fields, [], true)
  assert.equal(Object.hasOwn(objectMapped.rows[0], 'priceRank'), false)
  assert.equal(objectMapped.rows[1].priceRank, null)
})

test('部屋タイプ別の実績は料金だけを消す修正を送れる', () => {
  const { payloads } = buildPayloads([{ date: '2026-12-01', roomTypeCode: 'STD', priceRank: null }], { kind: 'daily-room-data' }, new Date('2026-12-09T00:00:00Z'))
  assert.equal(payloads.length, 1)
  assert.deepEqual(payloads[0].body.rows, [{ date: '2026-12-01', roomTypeCode: 'STD', priceRank: null }])
})

test('部屋タイプ別の実績は実績項目が1つも無い行を送らない', () => {
  assert.throws(
    () => buildPayloads([{ date: '2026-12-01', roomTypeCode: 'STD' }], { kind: 'daily-room-data' }, new Date('2026-12-09T00:00:00Z')),
    /どれも無い行が 1 件/
  )
})

test('チャネル別の実績は行が短く終わった任意列を送らず、末尾カンマは null にする', () => {
  const table = {
    headers: ['宿泊日', 'チャネル', '販売室数', '室料'],
    records: [
      { cells: ['2026/12/01', 'RAKUTEN', '30'], line: 2 },
      { cells: ['2026/12/01', 'RAKUTEN', '30', ''], line: 3 },
    ],
  }
  const { rows, errors } = convertRows(table, { date: '宿泊日', channel: 'チャネル', roomsSold: '販売室数', revenue: '室料' }, DATASETS['ota-channel-data'].fields, [], true)
  assert.deepEqual(errors, [])
  assert.deepEqual(rows, [
    { date: '2026-12-01', channel: 'RAKUTEN', roomsSold: 30 },
    { date: '2026-12-01', channel: 'RAKUTEN', roomsSold: 30, revenue: null },
  ])
  assert.equal(Object.hasOwn(rows[0], 'revenue'), false)

  const objectMapped = convertRows(table, { date: '宿泊日', channel: 'チャネル', roomsSold: '販売室数', revenue: { column: '室料' } }, DATASETS['ota-channel-data'].fields, [], true)
  assert.equal(Object.hasOwn(objectMapped.rows[0], 'revenue'), false)
  assert.equal(objectMapped.rows[1].revenue, null)
})

test('チャネル別の実績で未来の日付は送らない', () => {
  assert.throws(
    () => buildPayloads([{ date: '2026-12-10', channel: 'RAKUTEN', roomsSold: 10 }], { kind: 'ota-channel-data' }, new Date('2026-12-09T00:00:00Z')),
    /今日（2026-12-09）より後/
  )
})

test('チャネル別の実績は販促だけの修正を送れ、実績項目が無い行は止める', () => {
  const { payloads } = buildPayloads([{ date: '2026-12-01', channel: 'RAKUTEN', campaignFlag: false }], { kind: 'ota-channel-data' }, new Date('2026-12-09T00:00:00Z'))
  assert.equal(payloads.length, 1)
  assert.deepEqual(payloads[0].body.rows, [{ date: '2026-12-01', channel: 'RAKUTEN', campaignFlag: false }])
  assert.throws(
    () => buildPayloads([{ date: '2026-12-01', channel: 'RAKUTEN' }], { kind: 'ota-channel-data' }, new Date('2026-12-09T00:00:00Z')),
    /どれも無い行が 1 件/
  )
})

test('既存値を残す取り込みでも、必須列が短く切れていれば default にせずエラーにする', () => {
  const table = {
    headers: ['宿泊日', 'チャネル', '販売室数'],
    records: [{ cells: ['2026/12/01'], line: 2 }],
  }
  const { rows, errors } = convertRows(
    table,
    { date: '宿泊日', channel: { column: 'チャネル', default: 'OTHER' }, roomsSold: '販売室数' },
    DATASETS['ota-channel-data'].fields,
    [],
    true
  )
  assert.deepEqual(rows, [])
  assert.equal(errors[0].field, 'channel')
})

test('既存値を残す取り込みでは、sum の列が行に無ければ送らない', () => {
  const table = {
    headers: ['宿泊日', 'チャネル', '販売室数', '室料A', '室料B'],
    records: [
      { cells: ['2026/12/01', 'RAKUTEN', '30'], line: 2 },
      { cells: ['2026/12/01', 'RAKUTEN', '30', '', ''], line: 3 },
    ],
  }
  const columns = { date: '宿泊日', channel: 'チャネル', roomsSold: '販売室数', revenue: { sum: ['室料A', '室料B'] } }
  const omitted = convertRows(table, columns, DATASETS['ota-channel-data'].fields, [], true)
  assert.equal(Object.hasOwn(omitted.rows[0], 'revenue'), false)
  assert.equal(omitted.rows[1].revenue, null)

  const legacy = convertRows(table, columns, DATASETS['ota-channel-data'].fields)
  assert.equal(legacy.rows[0].revenue, null)
})

test('review-scores: 行が短く終わった任意項目は送らず、末尾の空欄だけを null にする', () => {
  const t = toTable(parseCsv('取得日,取得元,評価点,口コミ件数\n2026/12/01,rakuten,4.2\n2026/12/01,google,4.1,\n'), 1)
  const columns = { capturedDate: '取得日', source: '取得元', score: '評価点', reviewCount: '口コミ件数' }
  const { rows, errors } = convertRows(t, columns, DATASETS['review-scores'].fields, [], true)
  assert.deepEqual(errors, [])
  assert.deepEqual(rows, [
    { capturedDate: '2026-12-01', source: 'rakuten', score: 4.2 },
    { capturedDate: '2026-12-01', source: 'google', score: 4.1, reviewCount: null },
  ])
  assert.equal('reviewCount' in rows[0], false)
})

test('review-scores: concat の一部が行に無ければ口コミ件数を送らない', () => {
  const table = {
    headers: ['取得日', '取得元', '評価点', '件数A', '件数B'],
    records: [
      { cells: ['2026/12/01', 'rakuten', '4.2'], line: 2 },
      { cells: ['2026/12/01', 'google', '4.1', '12'], line: 3 },
      { cells: ['2026/12/01', 'jalan', '4.0', '', ''], line: 4 },
    ],
  }
  const columns = { capturedDate: '取得日', source: '取得元', score: '評価点', reviewCount: { concat: ['件数A', '件数B'], separator: '' } }
  const { rows, errors } = convertRows(table, columns, DATASETS['review-scores'].fields, [], true)
  assert.deepEqual(errors, [])
  assert.equal('reviewCount' in rows[0], false)
  assert.equal('reviewCount' in rows[1], false)
  assert.equal(rows[2].reviewCount, null)
})


test('review-scores: 必須のconcatは末尾の枝番が無くても基礎の値で送る', () => {
  const table = {
    headers: ['取得日', '取得元', '評価点', '枝番'],
    records: [{ cells: ['2026/12/01', 'rakuten', '4.2'], line: 2 }],
  }
  const columns = { capturedDate: '取得日', source: { concat: ['取得元', '枝番'] }, score: '評価点' }
  const { rows, errors } = convertRows(table, columns, DATASETS['review-scores'].fields, [], true)
  assert.deepEqual(errors, [])
  assert.deepEqual(rows, [{ capturedDate: '2026-12-01', source: 'rakuten', score: 4.2 }])
})

test('競合価格の取得日時はPCのタイムゾーンではなく日本時間で読む', () => {
  const table = {
    headers: ['施設', '日付', '取得日時'],
    records: [
      { cells: ['競合A', '2026/12/20', '2026/12/08 10:00'], line: 2 },
      { cells: ['競合A', '2026/12/21', '2026-12-08T10:00:00Z'], line: 3 },
    ],
  }
  const columns = { competitorName: '施設', date: '日付', observedAt: '取得日時' }
  const { rows, errors } = convertRows(table, columns, DATASETS['competitor-prices'].fields)
  assert.deepEqual(errors, [])
  assert.equal(rows[0].observedAt, '2026-12-08T01:00:00.000Z')
  assert.equal(rows[1].observedAt, '2026-12-08T10:00:00.000Z')
})

test('競合価格は取得日時が無ければ実行時刻を入れ、入っているものは残す', () => {
  const now = new Date('2026-12-09T01:02:03.456Z')
  const rows = /** @type {Record<string, unknown>[]} */ (buildPayloads([
    { competitorName: '競合A', date: '2026-12-20', price1P: 10000 },
    { competitorName: '競合A', date: '2026-12-21', price1P: 11000, observedAt: '2026-12-08T10:00:00.000Z' },
  ], { kind: 'competitor-prices' }, now).payloads[0].body.rows)
  assert.equal(rows[0].observedAt, now.toISOString())
  assert.equal(rows[1].observedAt, '2026-12-08T10:00:00.000Z')
})

test('予約明細: 単日でもupsertは件数・バイト数で分割し空になった旧範囲も同じbatchに含める', () => {
  for (const [n, length] of [[10001, 1], [6000, 560]]) {
    const rows = Array.from({length: n}, (_, i) => ({ ...r('2026-12-10'), reservationCode: 'R' + i, field: 'あ'.repeat(length) }))
    const {payloads} = buildPayloads(rows, {kind: 'reservations', mode: 'upsert', window: { pastDays: 10, futureDays: 0 }}, new Date('2026-12-10T00:00:00Z'))
    assert.ok(payloads.length > 1)
    assert.equal(new Set(payloads.flatMap(p => /** @type {typeof rows} */ (p.body.rows).map(row => row.reservationCode))).size, n)
    const first = /** @type {Record<string, unknown>} */ (payloads[0].body.batch)
    for (const p of payloads) {
      const batch = /** @type {Record<string, unknown>} */ (p.body.batch)
      assert.equal(batch.id, first.id)
      assert.equal(batch.stayFrom, '2026-11-30')
      assert.equal(batch.stayTo, '2026-12-10')
      assert.ok(Buffer.byteLength(JSON.stringify(p.body)) <= MAX_PAYLOAD_BYTES)
    }
  }
})
