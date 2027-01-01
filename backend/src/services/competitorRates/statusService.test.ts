import { expect, it, vi } from 'vitest'
import { displayRun, getCompetitorFetchStatusService } from './statusService.js'

const mocks = vi.hoisted(() => ({ findMany: vi.fn(), groupBy: vi.fn() }))
vi.mock('../../lib/prisma.js', () => ({ prisma: {
  competitor: { findMany: async () => [] }, competitorFetchRun: mocks,
} }))
vi.mock('./sources.js', () => ({ competitorRateSources: [] }))

const legacy = { source: 'jalan', observations: 0, status: 'failed',
  errorMessage: 'シーウッドホテル宮古島：10日中7日取得。未取得 2027-01-19、2027-01-20、2027-01-21。' }

it('旧記録の合計を個別の成功・障害と混同しない', () => {
  expect(displayRun(legacy).status).toBe('unconfirmed')
  const paused = { ...legacy, errorMessage: 'アラマンダ：7日中7日取得。official 休止・設定確認' }
  expect(displayRun(paused).status).toBe('unconfirmed')
  expect(displayRun({ ...paused, source: 'official' }).status).toBe('skipped')
  for (const reason of ['処理中断', 'jalan 取得・条件照合不可', 'アクセス制限', '混雑']) {
    expect(displayRun({ ...legacy, errorMessage: legacy.errorMessage + reason }).status).toBe('failed')
  }
  expect(displayRun({ ...legacy, errorMessage: 'BLOCKED: ホテル' }).status).toBe('failed')
})

it('直近20回より前の保存日時を施設別に取得し、未確認を連続障害に含めない', async () => {
  const now = new Date()
  const prior = new Date('2026-12-01T12:00Z')
  mocks.findMany.mockResolvedValue(Array.from({ length: 25 }, () => ({ ...legacy, startedAt: now, finishedAt: now })))
  mocks.groupBy.mockResolvedValue([{ source: 'jalan', _max: { startedAt: new Date(+prior - 1000), finishedAt: prior } }])
  const [row] = await getCompetitorFetchStatusService('hotel-a')
  expect(mocks.groupBy).toHaveBeenCalledWith(expect.objectContaining({
    where: expect.objectContaining({ hotelId: 'hotel-a', observations: { gt: 0 } }),
  }))
  expect(row).toMatchObject({ consecutiveFailures: 0, lastSucceededAt: prior.toISOString(),
    lastRun: { status: 'unconfirmed', observations: 0 } })
})
