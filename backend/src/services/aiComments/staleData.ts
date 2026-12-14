import { isDemoTenant, type Freshness } from '../dataFreshnessService.js'

const iso = (d: Date) => d.toISOString().slice(0, 10)
const jstDateTime = (d: Date) => new Date(d.getTime() + 9 * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')

export interface StaleDataFacts {
  /** 最後に取り込んだ時点（JST。「2026-12-09 09:00」） */
  latestBookingAt: string | null
  /** 実績のある最後の日（「2026-12-09」） */
  latestActualDate: string | null
  bookingAgeDays: number | null
  actualLagDays: number | null
  staleBooking: boolean
  staleActuals: boolean
  reasons: string[]
}

/** AI の事実の束に入れるデータの古さ。デモ・トライアルと、止まっていないホテルでは null */
export function staleDataFacts(freshness: Freshness, tenant: { code: string; trialExpiresAt: Date | null }): StaleDataFacts | null {
  if (isDemoTenant(tenant) || freshness.reasons.length === 0) return null
  return {
    latestBookingAt: freshness.latestBookingAt ? jstDateTime(freshness.latestBookingAt) : null,
    latestActualDate: freshness.latestActualDate ? iso(freshness.latestActualDate) : null,
    bookingAgeDays: freshness.bookingAgeDays,
    actualLagDays: freshness.actualLagDays,
    staleBooking: freshness.staleBooking,
    staleActuals: freshness.staleActuals,
    reasons: freshness.reasons,
  }
}
