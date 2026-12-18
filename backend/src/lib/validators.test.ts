import { describe, it, expect } from 'vitest'
import {
  loginSchema,
  approveRanksSchema,
  registerSchema,
  createPriceRankSchema,
  updateStrategySchema,
  recomputeForecastSchema,
  updateHotelSettingsSchema,
  idParamSchema,
  MAX_FORECAST_RANGE_DAYS,
  MAX_QUERY_RANGE_DAYS,
  dateOnlyInputSchema,
  eventsQuerySchema,
  competitorPricesQuerySchema,
  createPriceBoundSchema,
  analysisPreferenceSchema,
  updateAnalysisPreferenceSchema,
  roomClosuresQuerySchema,
  groupBookingsQuerySchema,
} from './validators.js'
import { addUtcDays, todayJst } from './date.js'

describe('loginSchema', () => {
  it('有効なメールアドレスと空でないパスワードを受け入れる', () => {
    const result = loginSchema.safeParse({
      email: 'user@example.com',
      password: 'anything',
    })
    expect(result.success).toBe(true)
  })

  it('不正なメールアドレスを拒否する', () => {
    const result = loginSchema.safeParse({
      email: 'not-an-email',
      password: 'anything',
    })
    expect(result.success).toBe(false)
  })

  it('空のパスワードを拒否する', () => {
    const result = loginSchema.safeParse({
      email: 'user@example.com',
      password: '',
    })
    expect(result.success).toBe(false)
  })

  it('メールアドレスを小文字へ正規化する（#44）', () => {
    // 大文字混じりでも既存ユーザー（小文字保存）を findUnique で引けるようにする
    const result = loginSchema.safeParse({
      email: 'Admin@Demo-Hotel.Example.COM',
      password: 'Admin1234',
    })
    expect(result.success).toBe(true)
    expect(result.success && result.data.email).toBe('admin@demo-hotel.example.com')
  })

  it('前後の空白を取り除いてから正規化する（#44）', () => {
    const result = loginSchema.safeParse({ email: '  USER@Example.com  ', password: 'x' })
    expect(result.success).toBe(true)
    expect(result.success && result.data.email).toBe('user@example.com')
  })
})

describe('registerSchema', () => {
  const valid = {
    email: 'user@example.com',
    password: 'Password12!',
    name: 'テストユーザー',
  }

  it('英大文字・英小文字・数字・記号を含む10文字以上のパスワードを受け入れる（#142、チェックシート 22-5）', () => {
    const result = registerSchema.safeParse(valid)
    expect(result.success).toBe(true)
  })

  it('10文字未満のパスワードを拒否する（以前の下限の8文字・9文字も通さない — #142）', () => {
    for (const password of ['Pass1!', 'Passwo1!', 'Passwor1!']) {
      const result = registerSchema.safeParse({ ...valid, password })
      expect(result.success).toBe(false)
      if (!result.success) expect(result.error.issues[0].message).toBe('パスワードは10文字以上である必要があります')
    }
  })

  it('大文字を含まないパスワードを拒否する', () => {
    const result = registerSchema.safeParse({ ...valid, password: 'password12!' })
    expect(result.success).toBe(false)
  })

  it('数字を含まないパスワードを拒否する', () => {
    const result = registerSchema.safeParse({ ...valid, password: 'Passwordx!' })
    expect(result.success).toBe(false)
  })

  it('記号を含まないパスワードを拒否する（チェックシート 22-5「英数記号」）', () => {
    const result = registerSchema.safeParse({ ...valid, password: 'Password12' })
    expect(result.success).toBe(false)
    if (!result.success) expect(result.error.issues[0].message).toBe('記号を含めてください')
  })

  it('全角の文字や空白は記号に数えない', () => {
    for (const password of ['Password12あ', 'Password12 ']) {
      expect(registerSchema.safeParse({ ...valid, password }).success).toBe(false)
    }
  })

  it('名前が空の場合は拒否する', () => {
    const result = registerSchema.safeParse({ ...valid, name: '' })
    expect(result.success).toBe(false)
  })

  it('メールアドレスを小文字へ正規化する（#44）', () => {
    // 正規化しないと User@x と user@x が別ユーザーとして登録できてしまう
    const result = registerSchema.safeParse({ ...valid, email: 'User@Example.COM' })
    expect(result.success).toBe(true)
    expect(result.success && result.data.email).toBe('user@example.com')
  })

  it('大小文字違いの登録は同じ正規化結果になる（重複検知が効く — #44）', () => {
    const upper = registerSchema.safeParse({ ...valid, email: 'USER@EXAMPLE.COM' })
    const lower = registerSchema.safeParse({ ...valid, email: 'user@example.com' })
    expect(upper.success && lower.success).toBe(true)
    expect(upper.success && upper.data.email).toBe(lower.success ? lower.data.email : '')
  })
})

describe('createPriceRankSchema', () => {
  const base = {
    hotelId: 'cljk1234500000000000abcd',
    label: 'A',
    price1P: 5000,
    price2P: 8000,
  }

  it('rank 100 以下は受け入れる（F-SET-02: 最大100段階。はいむるぶしの80段階も入る）', () => {
    for (const rank of [40, 80, 100]) {
      expect(createPriceRankSchema.safeParse({ ...base, rank }).success).toBe(true)
    }
  })

  it('rank が100を超える場合は拒否する', () => {
    const result = createPriceRankSchema.safeParse({ ...base, rank: 101 })
    expect(result.success).toBe(false)
  })

  it('rank が1未満(0以下)の場合は拒否する', () => {
    const result = createPriceRankSchema.safeParse({ ...base, rank: 0 })
    expect(result.success).toBe(false)
  })
})

describe('updateStrategySchema', () => {
  const hotelId = 'cljk1234500000000000abcd'

  it('重み付けの合計が100の場合は受け入れる（F-DP-02）', () => {
    const result = updateStrategySchema.safeParse({
      hotelId,
      weightOccupancy: 40,
      weightAdr: 30,
      weightCompetitor: 30,
    })
    expect(result.success).toBe(true)
  })

  it('重み付けの合計が100でない場合は拒否する', () => {
    const result = updateStrategySchema.safeParse({
      hotelId,
      weightOccupancy: 40,
      weightAdr: 30,
      weightCompetitor: 20,
    })
    expect(result.success).toBe(false)
  })
})

describe('recomputeForecastSchema (C-3)', () => {
  const hotelId = 'demo-hotel-001'
  const iso = (d: Date) => d.toISOString().slice(0, 10)

  it('日付を省略した場合は受け入れる（既定値で再計算する）', () => {
    expect(recomputeForecastSchema.safeParse({ hotelId }).success).toBe(true)
  })

  it('開始日が今日（JST）なら受け入れる', () => {
    const result = recomputeForecastSchema.safeParse({ hotelId, startDate: iso(todayJst()) })
    expect(result.success).toBe(true)
  })

  it('過去日を開始日に指定すると拒否する', () => {
    const result = recomputeForecastSchema.safeParse({
      hotelId,
      startDate: iso(addUtcDays(todayJst(), -1)),
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0].message).toContain('本日以降')
    }
  })

  it('開始日が終了日より後なら拒否する', () => {
    const start = addUtcDays(todayJst(), 10)
    const result = recomputeForecastSchema.safeParse({
      hotelId,
      startDate: iso(start),
      endDate: iso(addUtcDays(start, -1)),
    })
    expect(result.success).toBe(false)
  })

  it('期間がちょうど366日なら受け入れる', () => {
    const start = todayJst()
    const result = recomputeForecastSchema.safeParse({
      hotelId,
      startDate: iso(start),
      endDate: iso(addUtcDays(start, MAX_FORECAST_RANGE_DAYS - 1)),
    })
    expect(result.success).toBe(true)
  })

  it('期間が367日以上なら拒否する', () => {
    const start = todayJst()
    const result = recomputeForecastSchema.safeParse({
      hotelId,
      startDate: iso(start),
      endDate: iso(addUtcDays(start, MAX_FORECAST_RANGE_DAYS)),
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0].message).toContain(`${MAX_FORECAST_RANGE_DAYS}日`)
    }
  })

  it('開始日を省略して終了日だけ指定した場合は今日起点で期間を判定する', () => {
    const tooFar = addUtcDays(todayJst(), MAX_FORECAST_RANGE_DAYS)
    expect(recomputeForecastSchema.safeParse({ hotelId, endDate: iso(tooFar) }).success).toBe(false)
  })
})

describe('updateHotelSettingsSchema の weekendDays (C-11)', () => {
  it('既定の金・土 [5, 6] を受け入れる', () => {
    expect(updateHotelSettingsSchema.safeParse({ weekendDays: [5, 6] }).success).toBe(true)
  })

  it('省略できる（週末定義を変えない更新）', () => {
    expect(updateHotelSettingsSchema.safeParse({ name: 'ホテル名' }).success).toBe(true)
  })

  it('空配列は拒否する（週末が存在しない設定を作らせない）', () => {
    const result = updateHotelSettingsSchema.safeParse({ weekendDays: [] })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0].message).toContain('1曜日以上')
    }
  })

  it('重複した曜日は拒否する', () => {
    const result = updateHotelSettingsSchema.safeParse({ weekendDays: [5, 5, 6] })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues[0].message).toContain('重複')
    }
  })

  it('範囲外の曜日番号は拒否する', () => {
    expect(updateHotelSettingsSchema.safeParse({ weekendDays: [7] }).success).toBe(false)
    expect(updateHotelSettingsSchema.safeParse({ weekendDays: [-1] }).success).toBe(false)
  })

  it('全7曜日の指定は受け入れる（毎日が週末という運用を許す）', () => {
    expect(updateHotelSettingsSchema.safeParse({ weekendDays: [0, 1, 2, 3, 4, 5, 6] }).success).toBe(
      true
    )
  })
})

describe('idParamSchema (C-11)', () => {
  it('通常の ID を受け入れる', () => {
    expect(idParamSchema.safeParse({ id: 'demo-hotel-001' }).success).toBe(true)
  })

  it('空文字・不正な文字を含む ID を拒否する', () => {
    expect(idParamSchema.safeParse({ id: '' }).success).toBe(false)
    expect(idParamSchema.safeParse({ id: '../etc/passwd' }).success).toBe(false)
    expect(idParamSchema.safeParse({ id: 'a'.repeat(65) }).success).toBe(false)
  })
})

describe('dateOnlyInputSchema (#90)', () => {
  it('YYYY-MM-DD を UTC 0時の Date にする', () => {
    const result = dateOnlyInputSchema.safeParse('2026-09-23')
    expect(result.success).toBe(true)
    if (result.success) expect(result.data.toISOString()).toBe('2026-09-23T00:00:00.000Z')
  })

  it.each(['2026-09-23T00:00:00+09:00', '2026-09-23T15:00:00Z', '2026/09/23', '20260923', ''])(
    '時刻付き・区切り違いの値 %s は拒否する（UTC 変換で前日にずれるのを防ぐ）',
    (value) => {
      expect(dateOnlyInputSchema.safeParse(value).success).toBe(false)
    }
  )

  it('存在しない日付は拒否する', () => {
    expect(dateOnlyInputSchema.safeParse('2026-02-30').success).toBe(false)
    expect(dateOnlyInputSchema.safeParse('2026-13-01').success).toBe(false)
  })

  it('文字列以外は拒否する', () => {
    expect(dateOnlyInputSchema.safeParse(20260923).success).toBe(false)
  })
})

describe('期間の上限 (#90)', () => {
  const hotelId = 'demo-hotel-001'
  const iso = (d: Date) => d.toISOString().slice(0, 10)
  const start = new Date('2026-01-01T00:00:00Z')

  it(`${MAX_QUERY_RANGE_DAYS}日までは受け入れ、それを超えると拒否する`, () => {
    const within = { hotelId, startDate: iso(start), endDate: iso(addUtcDays(start, MAX_QUERY_RANGE_DAYS - 1)) }
    const over = { hotelId, startDate: iso(start), endDate: iso(addUtcDays(start, MAX_QUERY_RANGE_DAYS)) }
    for (const schema of [eventsQuerySchema, competitorPricesQuerySchema]) {
      expect(schema.safeParse(within).success).toBe(true)
      expect(schema.safeParse(over).success).toBe(false)
    }
  })

  it('イベント一覧は期間を省略できる', () => {
    expect(eventsQuerySchema.safeParse({ hotelId }).success).toBe(true)
  })

  it('日付の形式が違うときは、期間のチェックを動かさずに項目のエラーだけを返す（zod 4 で 500 になっていた）', () => {
    const shifted = { hotelId, startDate: `${iso(start)}T00:00:00+09:00`, endDate: iso(start) }
    for (const schema of [eventsQuerySchema, competitorPricesQuerySchema, recomputeForecastSchema]) {
      const result = schema.safeParse(shifted)
      expect(result.success).toBe(false)
      if (!result.success) {
        expect(result.error.issues.map((i) => i.path.join('.'))).toEqual(['startDate'])
        expect(result.error.issues[0].message).toBe('日付は YYYY-MM-DD 形式で指定してください')
      }
    }
  })
})

describe('全体のチェックの並び（zod 4 の ifFieldsValid）', () => {
  it('前の全体のチェックが不合格でも、後ろの全体のチェックのエラーもまとめて返す（zod 3 と同じ）', () => {
    const result = createPriceBoundSchema.safeParse({
      hotelId: 'demo-hotel-001',
      startDate: '2026-02-10',
      endDate: '2026-02-01',
      minRank: 10,
      maxRank: 5,
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.map((i) => i.message)).toEqual([
        '開始日は終了日以前である必要があります',
        '下限は上限以下にしてください',
      ])
    }
  })

  it('項目のエラーがあるときは全体のチェックを動かさない', () => {
    const result = createPriceBoundSchema.safeParse({
      hotelId: 'demo-hotel-001',
      startDate: '2026-02-10',
      endDate: '2026-02-01',
      minRank: 0,
      maxRank: 5,
    })
    expect(result.success).toBe(false)
    if (!result.success) {
      expect(result.error.issues.map((i) => i.path.join('.'))).toEqual(['minRank'])
    }
  })
})


describe('80段階施設の一括承認', () => {
  const input = {hotelId:'hotel-1',year:2030,month:2,expectedVersion:0,password:'test-only',changes:[{date:'2030-02-02',roomTypeId:'room-1',rank:80}]}
  it('80・100を許可し、101は拒否する', () => {
    for (const rank of [80,100]) expect(approveRanksSchema.safeParse({...input,changes:[{...input.changes[0],rank}]}).success).toBe(true)
    expect(approveRanksSchema.safeParse({...input,changes:[{...input.changes[0],rank:101}]}).success).toBe(false)
  })
})

describe('期間の逆転を拒否する', () => {
  const hotelId = 'demo-hotel-001'

  it('販売停止と団体の一覧取得で from が to より後なら拒否する', () => {
    for (const schema of [roomClosuresQuerySchema, groupBookingsQuerySchema]) {
      expect(schema.safeParse({ hotelId, from: '2026-10-01', to: '2026-09-30' }).success).toBe(false)
      expect(schema.safeParse({ hotelId, from: '2026-09-01', to: '2026-09-30' }).success).toBe(true)
      expect(schema.safeParse({ hotelId, from: '2026-09-01' }).success).toBe(true)
    }
  })

  it('クロス分析の保存設定で開始日が終了日より後なら拒否する', () => {
    const item = {
      selection: '全体',
      showRooms: true,
      showGuests: true,
      showADR: true,
      showReservations: true,
      individualGroupTotal: 'total',
    }
    const analysis = {
      dateFrom: '2026-10-01',
      dateTo: '2026-09-30',
      displayMode: 'table',
      graphType: 'total',
      channelAnalysis: item,
      regionAnalysis: item,
      groupAnalysis: item,
      cancelAnalysis: item,
      otherAnalysis: item,
      reservationTypeView: 'reservation',
      includeBatch: true,
    }
    expect(updateAnalysisPreferenceSchema.safeParse({ hotelId, analysis }).success).toBe(false)
    expect(updateAnalysisPreferenceSchema.safeParse({ hotelId, analysis: { ...analysis, dateFrom: '2026-09-01' } }).success).toBe(true)
    // 保存済みの古い値は読める形に残す。期間だけの不正で表示項目などの設定まで消さない
    expect(analysisPreferenceSchema.safeParse(analysis).success).toBe(true)
  })
})
