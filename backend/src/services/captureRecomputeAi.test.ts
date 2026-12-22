import { describe, expect, it, vi } from 'vitest'

const ai = vi.hoisted(() => ({ comments: vi.fn(), insights: vi.fn() }))
vi.mock('./forecast/forecastService.js', () => ({ recomputeForecastService: vi.fn(), landingHorizonEnd: () => new Date() }))
vi.mock('./pricingService.js', () => ({ recomputeSimulationService: vi.fn() }))
vi.mock('./dashboardService.js', () => ({ createKpiSnapshotService: vi.fn() }))
vi.mock('./dataFreshnessService.js', () => ({ checkDataFreshnessService: vi.fn() }))
vi.mock('./alertRulesService.js', () => ({ evaluateAlertsService: vi.fn() }))
vi.mock('./externalSignals/agent/collect.js', () => ({ createAgentClient: () => ({}) }))
vi.mock('./aiComments/generate.js', () => ({ generateAiCommentsForHotel: ai.comments }))
vi.mock('./aiComments/analysis.js', () => ({ generateAnalysisInsightsForHotel: ai.insights }))

import { recomputeCapturedHotel } from './captureRecomputeService.js'

describe('受信後の再計算と AI 解説', () => {
  it('AI 解説が作れなくても再計算は失敗にせず、もう一方の解説は作る', async () => {
    ai.comments.mockRejectedValue(new Error('credit balance is too low'))
    ai.insights.mockRejectedValue(new Error('credit balance is too low'))
    await expect(recomputeCapturedHotel('hotel-1')).resolves.toBeUndefined()
    expect(ai.comments).toHaveBeenCalledTimes(1)
    expect(ai.insights).toHaveBeenCalledTimes(1)
  })
})
