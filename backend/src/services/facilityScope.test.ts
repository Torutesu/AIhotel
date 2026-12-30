import { expect, it, vi } from 'vitest'
import { withRateChecks } from './facilityOps.js'

const { load, scope } = vi.hoisted(() => ({
  load: vi.fn(async () => new Map()),
  scope: { rateGroupCode: 'ガーデンビュー・デラックス', roomTypeCode: 'GVD' },
}))
vi.mock('./integrationRunService.js', () => ({ tlObservationScope: () => scope }))
vi.mock('./siteControllerCaptureService.js', () => ({ loadSiteControllerDays: load }))
vi.mock('../lib/prisma.js', () => ({ prisma: {
  hotel: { findFirst: async () => ({ id: 'prod-haimurubushi-v68075' }) },
  roomType: { findFirst: async () => ({ id: 'base' }) },
  priceRank: { findMany: async () => [] },
} }))

it('uses only the bound room for the read-only preview and rejects other scopes', async () => {
  const state = {hotelId:'prod-haimurubushi-v68075',year:2099,month:2,version:1,
    entries:[{date:'2099-02-02', roomTypeId:'base',rank:1,label:'A',approvedBy:'tester',approvedAt:'2026-01-01'}]}
  expect(await withRateChecks(state)).toMatchObject({ratePreview:{writeEnabled:false,checks:[{status:'CHECK_APPROVAL'}]}})
  expect(load).toHaveBeenCalledWith(state.hotelId,new Date('2099-02-01'),new Date('2099-02-28'),'GVD')
  scope.roomTypeCode='OTHER'
  expect(await withRateChecks(state)).toBe(state)
  scope.roomTypeCode='GVD'
  scope.rateGroupCode='OTHER'
  expect(await withRateChecks(state)).toBe(state)
  expect(load).toHaveBeenCalledTimes(1)
})
