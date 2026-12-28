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
    observations: [{ source: 'jtb-breakfast', stayDate: start, observedAt: start, price2P: 1000 }],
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

it('公式確認済みの休館、満室、期限切れ、再販売を区別し、料金集計には含めない', async () => {
  const start = new Date('2099-01-01')
  const end = new Date('2099-01-06')
  const at = new Date(Date.now() - 60000)
  const old = new Date(Date.now() - 49 * 3600000)
  const day = (n: number) => new Date(Date.UTC(2099, 0, n))
  const full = { source: 'official-full-breakfast', observedAt: at, price2P: null }
  findMany.mockResolvedValueOnce([{
    id: 'test', name: 'ホテル', priceData: [{ date: day(4), observedAt: new Date(), price2P: 25000 }],
    observations: [
      { ...full, stayDate: day(1), source: 'official-closed-breakfast', observedAt: old },
      { ...full, stayDate: day(2) },
      { ...full, stayDate: day(3), observedAt: old },
      { ...full, stayDate: day(4) },
      { ...full, stayDate: day(5), source: 'rakuten-breakfast', price2P: 32000 },
      { ...full, stayDate: day(6), source: 'jtb-breakfast' },
    ],
  }])
  const [c] = (await getCompetitorAnalysisService('hotel', start, end)).competitors
  expect(c.availabilityNotes).toMatchObject([{ date: '2099-01-01', status: 'closed' }, { date: '2099-01-02', status: 'soldOut' }])
  expect(c.breakfastReference).toMatchObject([{ date: '2099-01-05', price: 32000 }])
  expect(c.byOccupancy[2].sampleSize).toBe(1)
})
