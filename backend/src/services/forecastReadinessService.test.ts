import { expect, it, vi } from 'vitest'
import { getForecastReadinessService } from './forecastReadinessService.js'
import { prisma } from '../lib/prisma.js'

vi.mock('../lib/prisma.js', () => ({
  prisma: {
    hotel: { findFirst: async () => ({ hotelType: 'RESORT' }) },
    dailyData: { count: vi.fn(async () => 313) },
    bookingCurveData: { groupBy: async () => [] },
    weatherForecast: { findFirst: async () => null },
    externalAgentRun: { findFirst: async () => null, count: async () => 0 },
    competitorPriceData: { count: async () => 0 },
    competitor: { count: async () => 0 },
  },
}))
vi.mock('./dayTypeService.js', () => ({
  loadDayTypeModel: async () => ({ paceClustering: { clusters: [] }, types: [] }),
}))
vi.mock('./externalSignals/jmaWeather.js', () => ({ weatherAreaCodeForHotel: () => null }))

it('uses sold rooms for demand history without requiring display occupancy', async () => {
  const result = await getForecastReadinessService('test')
  expect(prisma.dailyData.count).toHaveBeenCalledWith({
    where: { hotelId: 'test', date: { gte: expect.any(Date), lt: expect.any(Date) }, soldRooms: { not: null } },
  })
  expect(result.capabilities.find(c => c.key === 'baseline')?.status).toBe('active')
  expect(result.mode).toBe('learning')
})
