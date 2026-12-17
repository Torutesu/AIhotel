import { expect, it, vi } from 'vitest'
import { getCompetitorAnalysisService } from './analysisService.js'

const findMany = vi.hoisted(() => vi.fn())
vi.mock('../lib/prisma.js', () => ({ prisma: { competitor: { findMany } } }))

it('人数別に有効な泊数と中央値を返し、朝食付きは別枠に保つ', async () => {
  const start = new Date('2026-12-01')
  const end = new Date('2026-12-31')
  findMany.mockResolvedValueOnce([{
    id: 'test', name: 'ホテル', priceData: [
      { price1P: null, price2P: 35000 }, { price1P: 12000, price2P: 41000 },
      { price2P: 0 }, { price2P: 8000, soldOut: true },
    ],
    observations: [{ stayDate: start, observedAt: start, price2P: 1000 }],
  }])
  const data = await getCompetitorAnalysisService('hotel', start, end)
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { hotelId: 'hotel', isActive: true } }))
  expect(data.competitors[0]).toMatchObject({
    sampleSize: 1, medianPrice: 12000,
    byOccupancy: {
      2: { sampleSize: 2, minPrice: 35000, maxPrice: 41000, medianPrice: 38000 },
      3: { sampleSize: 0, medianPrice: null },
    },
    breakfastReference: [{ date: '2026-12-01', price: 1000 }],
  })
})
