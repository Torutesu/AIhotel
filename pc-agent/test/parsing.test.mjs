// @ts-check
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeBytes, parseCsv, toTable } from '../src/csv.mjs'
import { addDays, parseDate, todayJst } from '../src/dates.mjs'
import { stripJsonComments, validateConfig } from '../src/config.mjs'
import { isPiiHeader } from '../src/pii.mjs'

test('CSV: 引用符・改行入りの値・CRLF・空行', () => {
  const rows = parseCsv('a,b,c\r\n"1,5","x""y","複数\n行"\r\n\r\n2,,3\n')
  assert.deepEqual(rows.map((r) => r.cells), [['a', 'b', 'c'], ['1,5', 'x"y', '複数\n行'], ['2', '', '3']])
  assert.deepEqual(rows.map((r) => r.line), [1, 2, 5])
})

test('CSV: 閉じていない引用符はエラー', () => {
  assert.throws(() => parseCsv('a,"b\n'), /閉じていません/)
})

test('文字コード: Shift_JIS を自動で判定し、UTF-8 の BOM を外す', () => {
  const sjis = Uint8Array.from([0x97, 0x5c, 0x96, 0xf1, 0x2c, 0x31, 0x0d, 0x0a]) // 「予約,1」
  assert.deepEqual(decodeBytes(sjis), { text: '予約,1\r\n', encoding: 'shift_jis' })
  const utf8 = new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode('予約,1')])
  assert.deepEqual(decodeBytes(utf8), { text: '予約,1', encoding: 'utf-8' })
})

test('見出しの行を指定でき、見出し無しは #1 #2 で指す', () => {
  const rows = parseCsv('帳票名\n受付日,室数\n2026/12/1,2\n')
  assert.deepEqual(toTable(rows, 2).headers, ['受付日', '室数'])
  assert.deepEqual(toTable(rows, 0).headers, ['#1', '#2'])
})

test('見出しの行は空行を含むファイルの行番号で指定する', () => {
  const rows = parseCsv('\n帳票名\n受付日,室数\n2026/12/1,2\n')
  // 3行目が見出し。空行を数えないと3番目は最初のデータ行になる
  assert.deepEqual(toTable(rows, 3).headers, ['受付日', '室数'])
  assert.deepEqual(toTable(rows, 3).records.map((r) => r.cells), [['2026/12/1', '2']])
})

test('日付: 帳票の書き方を読み、存在しない日は null', () => {
  assert.equal(parseDate('2026/12/9'), '2026-12-09')
  assert.equal(parseDate('2026-12-09'), '2026-12-09')
  assert.equal(parseDate('20261209'), '2026-12-09')
  assert.equal(parseDate('2026年12月9日'), '2026-12-09')
  assert.equal(parseDate('2026/12/09 23:10'), '2026-12-09')
  assert.equal(parseDate('2026/02/30'), null)
  assert.equal(parseDate('R8/12/9'), null)
  assert.equal(parseDate(''), null)
})

test('日付: 日本時間で今日を出す', () => {
  assert.equal(todayJst(new Date('2026-12-09T15:30:00Z')), '2026-12-10')
  assert.equal(addDays('2026-12-31', 1), '2027-01-01')
})

test('設定: コメントを書け、足りない項目はまとめて知らせる', () => {
  assert.deepEqual(JSON.parse(stripJsonComments('{\n // コメント\n "a": "http://x//y", /* b */ "c": 1 }')), { a: 'http://x//y', c: 1 })
  assert.throws(
    () => validateConfig({ apiBaseUrl: 'http://example.com', datasets: [{ kind: 'nope' }] }, '/tmp/config.json'),
    (error) => error instanceof Error && /https/.test(error.message) && /kind/.test(error.message)
  )
  const ok = validateConfig(
    { apiBaseUrl: 'https://stg.example.com',
      expectedHotelId: 'haimurubushi-test', datasets: [{ kind: 'reservations', file: 'r*.csv', columns: {} }, { kind: 'daily-data', file: 'd.csv', columns: {} }] },
    '/srv/agent/config.json'
  )
  assert.equal(ok.workDir, '/srv/agent/work')
  assert.deepEqual(ok.datasets.map((d) => d.kind), ['daily-data', 'reservations'])
  assert.throws(
    () => validateConfig({ apiBaseUrl: 'https://stg.example.com', outboxMaxDays: 'abc', datasets: [{ kind: 'daily-data', file: 'd.csv', columns: {} }] }, '/tmp/config.json'),
    /outboxMaxDays/
  )
})

test('設定: http の接続先は localhost だけにする', () => {
  const datasets = [{ kind: 'daily-data', file: 'd.csv', columns: {} }]
  for (const apiBaseUrl of ['http://localhost:3001', 'http://127.0.0.1:3001', 'http://[::1]:3001']) {
    assert.equal(validateConfig({ expectedHotelId: 'test-hotel', apiBaseUrl, datasets }, '/tmp/config.json').apiBaseUrl, apiBaseUrl)
  }
  for (const apiBaseUrl of ['http://localhost.example.com', 'http://127.0.0.1.example.com', 'http://example.com', 'ftp://example.com']) {
    assert.throws(() => validateConfig({ expectedHotelId: 'test-hotel', apiBaseUrl, datasets }, '/tmp/config.json'), /https/)
  }
})

test('設定: afterSend の誤字では送った CSV を消さない', () => {
  const datasets = [{ kind: 'daily-data', file: 'd.csv', columns: {} }]
  assert.throws(
    () => validateConfig({ expectedHotelId: 'test-hotel', apiBaseUrl: 'https://stg.example.com', datasets, afterSend: 'kep' }, '/tmp/config.json'),
    /afterSend/
  )
  assert.equal(validateConfig({ expectedHotelId: 'test-hotel', apiBaseUrl: 'https://stg.example.com', datasets, afterSend: 'keep' }, '/tmp/config.json').afterSend, 'keep')
})

test('設定: 日数と時間は読める正の数だけにする', () => {
  const datasets = [{ kind: 'daily-data', file: 'd.csv', columns: {} }]
  for (const extra of [{ maxSourceAgeHours: 'abc' }, { outboxMaxDays: 0 }, { logRetentionDays: -1 }]) {
    assert.throws(() => validateConfig({ expectedHotelId: 'test-hotel', apiBaseUrl: 'https://stg.example.com', datasets, ...extra }, '/tmp/config.json'), /0より大きい数/)
  }
  const ok = validateConfig({ expectedHotelId: 'test-hotel', apiBaseUrl: 'https://stg.example.com', datasets, outboxMaxDays: '14' }, '/tmp/config.json')
  assert.equal(ok.outboxMaxDays, 14)
})

test('設定: フォルダ・業務日付・CSVの形の誤りを起動前に止める', () => {
  const base = { expectedHotelId: 'test-hotel', apiBaseUrl: 'https://stg.example.com', datasets: [{ kind: 'daily-data', file: 'd.csv', columns: {} }] }
  for (const extra of [
    { workDir: 0 },
    { stateDir: '' },
    { businessDate: { type: 'file', path: 'business-date.txt', expected: 'tomorrow' } },
  ]) {
    assert.throws(() => validateConfig({ ...base, ...extra }, '/tmp/config.json'), /workDir|stateDir|businessDate\.expected/)
  }
  for (const dataset of [
    { kind: 'daily-data', file: 'd.csv', columns: {}, required: 'false' },
    { kind: 'daily-data', file: 'd.csv', columns: {}, headerRow: 1.5 },
    { kind: 'daily-data', file: 'd.csv', columns: {}, delimiter: '||' },
    { kind: 'reservations', file: 'r.csv', columns: {}, window: { pastDays: -1 } },
    { kind: 'reservations', file: 'r.csv', columns: {}, window: { futureDays: '365' } },
  ]) {
    assert.throws(() => validateConfig({ expectedHotelId: 'test-hotel', apiBaseUrl: 'https://stg.example.com', datasets: [dataset] }, '/tmp/config.json'), /required|headerRow|delimiter|window/)
  }
  const ok = validateConfig(
    {
      ...base,
      businessDate: { type: 'file', path: 'business-date.txt', expected: 'yesterday' },
      datasets: [{ kind: 'reservations', file: 'r.csv', columns: {}, required: false, headerRow: 0, delimiter: '\t', window: { pastDays: 0, futureDays: 180 } }],
    },
    '/tmp/config.json'
  )
  assert.equal(ok.datasets[0].window?.futureDays, 180)
})

test('設定: 送らない条件の形の誤りを起動前に止める', () => {
  const base = { kind: 'reservations', file: 'r.csv', columns: {} }
  for (const skip of [
    { column: '状態', equals: ['仮'] },
    [{}],
    [{ equals: ['仮'] }],
    [{ column: '状態' }],
    [{ column: '状態', equals: '仮' }],
    [{ column: '状態', equals: [] }],
    [{ column: '状態', equals: ['仮'], empty: 'false' }],
  ]) {
    assert.throws(
      () => validateConfig({ expectedHotelId: 'test-hotel', apiBaseUrl: 'https://stg.example.com', datasets: [{ ...base, skip }] }, '/tmp/config.json'),
      /skip/
    )
  }
  const ok = validateConfig(
    { expectedHotelId: 'test-hotel', apiBaseUrl: 'https://stg.example.com', datasets: [{ ...base, skip: [{ column: '状態', equals: ['仮'] }, { column: '枝番', empty: true }] }] },
    '/tmp/config.json'
  )
  assert.equal(ok.datasets[0].skip?.length, 2)
})

test('設定: 列の対応表の形の誤りを起動前に止める', () => {
  const base = { kind: 'reservations', file: 'r.csv' }
  for (const columns of [
    { bookedDate: 1 },
    { bookedDate: {} },
    { bookedDate: { column: '受付日', concat: ['受付日'] } },
    { bookedDate: { column: '' } },
    { bookedDate: { concat: '受付日' } },
    { bookedDate: { concat: [] } },
    { bookedDate: { concat: ['予約番号', 2] } },
    { bookedDate: { sum: ['大人', ''] } },
    { bookedDate: { column: '経路', map: 'RAKUTEN' } },
    { bookedDate: { column: '経路', mapping: { 楽天: 'RAKUTEN' } } },
  ]) {
    assert.throws(
      () => validateConfig({ expectedHotelId: 'test-hotel', apiBaseUrl: 'https://stg.example.com', datasets: [{ ...base, columns }] }, '/tmp/config.json'),
      /columns/
    )
  }
  const ok = validateConfig(
    {
      expectedHotelId: 'test-hotel',
      apiBaseUrl: 'https://stg.example.com',
      datasets: [{
        ...base,
        columns: {
          bookedDate: '受付日',
          reservationCode: { concat: ['予約番号', '枝番'], separator: '-' },
          guests: { sum: ['大人', '子供'] },
          channel: { column: '経路', map: { 楽天: 'RAKUTEN' }, default: 'OTHER' },
          rooms: { value: 1 },
        },
      }],
    },
    '/tmp/config.json'
  )
  assert.equal(Object.keys(ok.datasets[0].columns).length, 5)
})

test('設定: 使えない項目や項目名の誤字を黙って無視しない', () => {
  const dataset = { kind: 'reservations', file: 'r.csv', columns: { bookedDate: '受付日' } }
  const base = { expectedHotelId: 'test-hotel', apiBaseUrl: 'https://stg.example.com', datasets: [dataset] }
  for (const raw of [
    { ...base, outboxMaxDay: 14 },
    { ...base, businesDate: { type: 'none' } },
    { ...base, credential: { type: 'env', name: 'REVST_INTEGRATION_KEY', targetName: 'revst-integration' } },
    { ...base, businessDate: { type: 'file', path: 'business-date.txt', fileName: 'business-date.txt' } },
    { ...base, datasets: [{ ...dataset, headerrow: 2 }] },
    { ...base, datasets: [{ ...dataset, window: { pastDays: 7, futureDay: 365 } }] },
    { ...base, datasets: [{ ...dataset, skip: [{ column: '状態', equals: ['仮'], equal: ['仮'] }] }] },
    { ...base, datasets: [{ ...dataset, columns: { ...dataset.columns, bookingDate: '受付日' } }] },
  ]) {
    assert.throws(() => validateConfig(raw, '/tmp/config.json'), /使えない|送る項目にありません/)
  }
})

test('個人情報らしい見出しを見分ける', () => {
  for (const h of [
    '宿泊者氏名', 'カナ氏名', 'お客様名', '利用者名', 'ゲスト名', '住所1', '電話番号', 'TEL', 'メールアドレス',
    'ふりがな', 'かな', '顧客名', 'Postcode', 'クレカ', '連絡先',
    'OTA予約番号', '会員No', '会員ナンバー', '備考',
    'Guest Name', 'CustomerFullName', 'First Name', 'Last Name', 'Surname', 'Given Name', 'Family Name', 'Traveler Name', 'Kana Name',
    'Phone Number', 'Mobile', 'Address1', 'Zip', 'Member ID', 'Membership Number', 'Member Code', '会員コード',
    'Date of Birth', 'DOB', 'Passport Number', 'Nationality', 'Gender',
    'OTA Confirmation Number', 'OTA Reservation No', 'External Reservation Number', 'Site Reservation Number',
    'Expedia Confirmation Number', 'Booking.com Confirmation Number', 'Agoda Booking ID', 'Rakuten Confirmation No',
    'Jalan.net Reservation Number', 'Trip.com Booking ID',
    '楽天予約番号', '楽天トラベル予約番号', 'じゃらん予約番号', '一休確認番号', 'アゴダ予約ID', '予約番号（るるぶトラベル）',
    '旅行会社予約番号', '旅行会社確認番号', '代理店予約番号',
    'Memo', 'Comment', 'Special Requests', 'Guest Request', 'Special Instructions', 'Guest Message', 'Customer Message', 'メッセージ',
    'Contact Number', 'Contact No', 'Loyalty Number', 'Rewards Number', 'Mileage Number', 'マイレージ番号',
    'zipcode', 'firstname', 'fullname', 'phonenumber', 'dateofbirth', 'passportnumber', 'Yahoo! Travel Reservation Number', 'Frequent Flyer Number', 'FF Number', 'FF番号',
    '特記事項', '注意事項', '連絡事項', '申し送り', '自由記述', 'フリー記述', 'Free Text',
  ]) assert.ok(isPiiHeader(h), h)
  for (const h of ['予約番号', '受付日', '室数', '部屋タイプ', '経路', 'Guest Count', 'Room Type Name', 'Plan Name', 'Company Name', 'Reservation Number', 'Booking Number']) assert.ok(!isPiiHeader(h), h)
})
