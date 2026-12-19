import { prisma } from '../lib/prisma.js'
import { openIntegrationAlert, resolveIntegrationAlerts } from './integrationRunService.js'
import { DEMO_TENANT_CODE } from './bootstrapService.js'

// データの古さ（はいむるぶし導入計画 P2-1・P2-4）。
// 予約（OTB・予約明細）と日次実績が止まっていても、予測・着地は最後に届いた値で計算が続く。
// 日次バッチの最初にホテルごとに確かめ、古ければダッシュボードのアラート（レベル5）に出す。届けば自動で消える。
// 連携キーの受信の監視（job integration-watch）は「受け口に届いたか」を見る。こちらは手で取り込むホテルも含め、中身の日付を見る。

const DAY_MS = 86_400_000

export const RULE_DATA_STALE = 'DATA_STALE'

/** 予約（OTB・予約明細）は毎日届く前提。最後の取得が今日・昨日でなければ古い */
export const OTB_STALE_AFTER_DAYS = 2
/** 日次実績は前日分が翌日に入る前提。最後の実績の日が今日から数えてこれより前なら古い（夜間バッチの遅れを1日許す） */
export const ACTUALS_STALE_AFTER_DAYS = 3

export interface FreshnessInput {
  /** 予約数（OTB）か予約明細を最後に取り込んだ時点。一度も無ければ null（対象外） */
  latestBookingAt: Date | null
  /** 実績のある最後の日。一度も無ければ null（対象外） */
  latestActualDate: Date | null
}

export interface Freshness {
  /** 予約（OTB・予約明細）を最後に取り込んだ時点。一度も無ければ null */
  latestBookingAt: Date | null
  /** 実績のある最後の日。一度も無ければ null */
  latestActualDate: Date | null
  bookingAgeDays: number | null
  actualLagDays: number | null
  staleBooking: boolean
  staleActuals: boolean
  reasons: string[]
}

/** JST の日付（UTC 0時の Date）に直す */
function jstDay(at: Date): number {
  const jst = new Date(at.getTime() + 9 * 3_600_000)
  return Date.UTC(jst.getUTCFullYear(), jst.getUTCMonth(), jst.getUTCDate())
}

/** 古さの判定（純関数）。today は JST の今日（UTC 0時） */
export function assessFreshness(input: FreshnessInput, today: Date): Freshness {
  const bookingAgeDays = input.latestBookingAt ? Math.round((today.getTime() - jstDay(input.latestBookingAt)) / DAY_MS) : null
  const actualLagDays = input.latestActualDate ? Math.round((today.getTime() - input.latestActualDate.getTime()) / DAY_MS) : null
  const staleBooking = bookingAgeDays != null && bookingAgeDays >= OTB_STALE_AFTER_DAYS
  const staleActuals = actualLagDays != null && actualLagDays >= ACTUALS_STALE_AFTER_DAYS
  const reasons: string[] = []
  if (staleBooking) reasons.push(`予約の取り込みが ${bookingAgeDays} 日前で止まっています（予測・オンハンドは、その時点の予約数で計算しています）`)
  if (staleActuals) reasons.push(`日次実績が ${actualLagDays} 日前の分までしかありません（それより後の日は実績なしとして扱っています）`)
  return { latestBookingAt: input.latestBookingAt, latestActualDate: input.latestActualDate, bookingAgeDays, actualLagDays, staleBooking, staleActuals, reasons }
}

/** デモ（デモテナント・トライアル）は、作ったときのデータのまま取り込みが無いのが正常 */
export function isDemoTenant(tenant: { code: string; trialExpiresAt: Date | null }): boolean {
  return tenant.code === DEMO_TENANT_CODE || tenant.trialExpiresAt != null
}

/** データの古さを読むだけの判定（アラートは開かない。AI の材料・日次バッチの共通入力） */
export async function measureDataFreshnessService(hotelId: string, today: Date): Promise<Freshness> {
  const [curve, reservation, actual] = await Promise.all([
    prisma.bookingCurveData.findFirst({ where: { hotelId }, orderBy: { capturedAt: 'desc' }, select: { capturedAt: true } }),
    prisma.reservation.findFirst({ where: { hotelId }, orderBy: { updatedAt: 'desc' }, select: { updatedAt: true } }),
    prisma.dailyData.findFirst({
      // 室料不明でも販売室数のある日は実績日。内訳取り込みが作る実績値の無い親行は数えない
      where: { hotelId, OR: [{ totalRevenue: { not: null } }, { soldRooms: { not: null } }], date: { lt: today } },
      orderBy: { date: 'desc' },
      select: { date: true },
    }),
  ])
  // 予約の推移の capturedAt は「その時点の予約数」の業務上の取得時点。明細行の updatedAt は、
  // 古い範囲を取り込み直しただけでも今の時刻になるため、推移が1件も無い旧データだけの目安に使う
  const latestBookingAt = curve?.capturedAt ?? reservation?.updatedAt ?? null
  return assessFreshness({ latestBookingAt, latestActualDate: actual?.date ?? null }, today)
}

/** ホテルのデータの古さを確かめ、アラートを開く・消す（日次バッチ） */
export async function checkDataFreshnessService(hotelId: string, today: Date): Promise<Freshness> {
  const [hotel, assessed] = await Promise.all([
    prisma.hotel.findUnique({
      where: { id: hotelId },
      select: { id: true, tenantId: true, tenant: { select: { code: true, trialExpiresAt: true } } },
    }),
    measureDataFreshnessService(hotelId, today),
  ])
  if (!hotel) return assessed
  // デモのホテルは確かめない（アラートを出さない）
  const freshness = isDemoTenant(hotel.tenant) ? { ...assessed, staleBooking: false, staleActuals: false, reasons: [] } : assessed
  if (freshness.reasons.length === 0) {
    await resolveIntegrationAlerts(hotelId, RULE_DATA_STALE)
  } else {
    await openIntegrationAlert(hotel, RULE_DATA_STALE, 'YELLOW', 'データが古くなっています', freshness.reasons.join('。'))
  }
  return freshness
}
