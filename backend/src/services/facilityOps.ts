import { tlObservationScope } from './integrationRunService.js'
import type { ApprovedRank, RankApprovalState } from '@hotel-revenue-system/shared/types'
import { prisma } from '../lib/prisma.js'
import { todayJst } from '../lib/date.js'
import { loadSiteControllerDays } from './siteControllerCaptureService.js'

const hotelId = 'prod-haimurubushi-v68075'
const tenantId = 'prod-haimurubushi'
const group = 'ガーデンビュー・デラックス'

export function tuesdayDue(now: Date, accounts: {
  channel: string; lastFetchedAt: Date | null; lastStatus: string | null; updatedAt: Date
}[]) {
  const jst = new Date(now.getTime() + 9 * 3600000)
  if (jst.getUTCDay() !== 2) return []
  const start = jst.setUTCHours(0, 0, 0, 0) - 9 * 3600000
  return accounts.filter(a => (!a.lastFetchedAt || +a.lastFetchedAt < start) &&
    !(a.lastStatus === 'FAILED' && +a.updatedAt >= start)).map(a => a.channel)
}

export async function scheduledOta(scope: { hotelId: string; tenantId: string }, now: Date) {
  if (scope.hotelId !== hotelId || scope.tenantId !== tenantId ||
      new Date(+now + 9 * 3600000).getUTCDay() !== 2) return []
  return tuesdayDue(now, await prisma.otaAccount.findMany({
    where: { tenantId, hotelId }, orderBy: { sortOrder: 'asc' },
    select: { channel: true, lastFetchedAt: true, lastStatus: true, updatedAt: true },
  }))
}

type Rank = { rank: number; label: string; price1P: number; updatedAt: Date }
type Observation = { stale: boolean; capturedAt: string; rateGroupCode: string; rankCode: string | null; price1P: number | null }

export function checkChange(entry: ApprovedRank, ranks: Rank[], observed: Observation | undefined, now: Date) {
  if (entry.keep || entry.decision === 'KEEP') return 'KEEP'
  const at = Date.parse(entry.approvedAt)
  if (!entry.approvedBy || !Number.isFinite(at) || at > +now ||
      entry.previousRank == null || entry.previousRank === entry.rank ||
      entry.decision !== (entry.rank > entry.previousRank ? 'UP' : 'DOWN')) return 'CHECK_APPROVAL'
  const before = ranks.find(r => r.rank === entry.previousRank)
  const after = ranks.find(r => r.rank === entry.rank)
  if (!before || !after || entry.label !== after.label ||
      [before, after].some(r => !/^[A-Z]{1,2}$/.test(r.label) || !Number.isSafeInteger(r.price1P) || r.price1P <= 0 || !(+r.updatedAt <= at) ||
        ranks.filter(other => other.label === r.label).length !== 1)) return 'CHECK_MAPPING'
  if (!observed || observed.stale || observed.rateGroupCode !== group ||
      !(Date.parse(observed.capturedAt) <= +now && Date.parse(observed.capturedAt) >= at)) return 'REFETCH'
  if (observed.rankCode === after.label && (observed.price1P == null || observed.price1P === after.price1P)) return 'MATCH'
  if (observed.rankCode !== before.label || (observed.price1P != null && observed.price1P !== before.price1P)) return 'CONFLICT'
  return 'PREVIEW'
}

// Read-only diagnostic for the authenticated monthly approvals view. Never a write permit.
export async function withRateChecks(state: RankApprovalState) {
  if (state.hotelId !== hotelId || !state.entries.length) return state
  const hotel = await prisma.hotel.findFirst({ where: { id: hotelId, tenantId, isActive: true, scRateGroupCode: group }, select: { id: true } })
  if (!hotel) return state
  const where = { hotelId, tenantId, isActive: true }
  const room = await prisma.roomType.findFirst({ where: { ...where, code: 'GVD' }, select: { id: true } })
  if (!room) return state
  const from = new Date(Date.UTC(state.year, state.month - 1, 1))
  const to = new Date(Date.UTC(state.year, state.month, 0))
  const ranks = await prisma.priceRank.findMany({ where, select: { rank: true, label: true, price1P: true, updatedAt: true } })
  const scope = tlObservationScope(tenantId, hotelId, group)
  if (scope.rateGroupCode !== group || (scope.roomTypeCode && scope.roomTypeCode !== 'GVD')) return state
  const days = await loadSiteControllerDays(hotelId, from, to, scope.roomTypeCode)
  const today = todayJst().toISOString().slice(0, 10)
  const now = new Date()
  const checks = state.entries.filter(e => e.roomTypeId === room.id && e.date >= today).map(e => ({
    date: e.date, roomTypeId: room.id, status: checkChange(e, ranks, days.get(e.date), now),
  }))
  return { ...state, ratePreview: { writeEnabled: false, checks } }
}
