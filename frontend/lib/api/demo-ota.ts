// デモモード（NEXT_PUBLIC_DEMO_MODE=true）の OTA 販促・OTA アカウント（c分析06）。
// 今日を基準に日付を作る（処理期限が過ぎたものと、これからのものを混ぜる）。一休.com はパスワードの期限切れで取得に失敗した例

import type { OtaAccount, OtaPromotion } from "./types"

const pad = (n: number) => String(n).padStart(2, "0")
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

function todayLocal(): Date {
  const now = new Date()
  return new Date(now.getFullYear(), now.getMonth(), now.getDate())
}

export function mockOtaPromotions(today: Date = todayLocal()): OtaPromotion[] {
  const d = (days: number) => iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days))
  const base = { fromOta: true, fetchedAt: null, lastYearSource: "imported" as const }
  return [
    { ...base, id: "p1", name: "楽天スーパーSALE", channel: "楽天トラベル", description: "最大50%OFF・ポイント最大10倍", deadline: d(-12), startDate: d(-5), endDate: d(2), stayStartDate: d(-5), stayEndDate: d(90), participation: "JOINED", lastYearParticipation: "JOINED", soldRooms: 182, sales: 3_276_000, redeemed: null, cost: 98_280 },
    { ...base, id: "p2", name: "じゃらんスペシャルウィーク", channel: "じゃらん", description: "クーポン 2,000円OFF（先着300枚）", deadline: d(-3), startDate: d(3), endDate: d(10), stayStartDate: d(3), stayEndDate: d(60), participation: "JOINED", lastYearParticipation: "DECLINED", soldRooms: 64, sales: 1_152_000, redeemed: 41, cost: 82_000 },
    { ...base, id: "p3", name: "一休 タイムセール", channel: "一休.com", description: "直前割 15%OFF", deadline: d(4), startDate: d(8), endDate: d(14), stayStartDate: d(8), stayEndDate: d(30), participation: "UNDECIDED", lastYearParticipation: "JOINED", soldRooms: null, sales: null, redeemed: null, cost: null },
    { ...base, id: "p4", name: "Booking.com Getaway Deal", channel: "Booking.com", description: "15%以上の割引で露出アップ", deadline: d(9), startDate: d(14), endDate: d(28), stayStartDate: d(14), stayEndDate: d(120), participation: "JOINED", lastYearParticipation: "NONE", soldRooms: null, sales: null, redeemed: null, cost: null },
    { ...base, id: "p5", name: "Expedia 秋のセール", channel: "Expedia", description: "会員価格 10%OFF", deadline: d(-20), startDate: d(-14), endDate: d(-1), stayStartDate: d(-14), stayEndDate: d(45), participation: "DECLINED", lastYearParticipation: "DECLINED", soldRooms: null, sales: null, redeemed: null, cost: null },
    { ...base, id: "p6", name: "Agoda 24時間限定セール", channel: "Agoda", description: "モバイル限定 20%OFF", deadline: d(-30), startDate: d(-25), endDate: d(-24), stayStartDate: d(-25), stayEndDate: d(30), participation: "JOINED", lastYearParticipation: "JOINED", soldRooms: 23, sales: 368_000, redeemed: null, cost: 55_200 },
  ]
}

export function mockOtaAccounts(today: Date = todayLocal()): OtaAccount[] {
  const tuesday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() - 2 + 7) % 7), 6)
  const fetched = tuesday.toISOString()
  const expires = (days: number) => iso(new Date(today.getFullYear(), today.getMonth(), today.getDate() + days))
  const account = (i: number, channel: string, facilityId: string, daysLeft: number | null, failed = false): OtaAccount => ({
    id: `ota-${i}`,
    channel,
    facilityId,
    passwordExpiresOn: daysLeft == null ? null : expires(daysLeft),
    passwordDaysLeft: daysLeft,
    status: failed ? "FAILED" : "OK",
    message: failed ? `${channel}のデータが取得できませんでした。パスワードの更新が必要です。` : null,
    lastFetchedAt: fetched,
    refreshRequestedAt: null,
    sortOrder: i,
  })
  return [
    account(1, "楽天トラベル", "R-102845", 12),
    account(2, "じゃらん", "J-558214", 3),
    account(3, "一休.com", "I-30412", -2, true),
    account(4, "Booking.com", "B-7729481", 64),
    account(5, "Expedia", "E-4451920", null),
    account(6, "Agoda", "A-995127", 41),
  ]
}
