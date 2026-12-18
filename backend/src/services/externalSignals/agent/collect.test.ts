import { describe, expect, it } from 'vitest'
import { collectExternalFactors, type MessagesClient } from './collect.js'

const hotel = { name: 'テストホテル', address: '東京都千代田区', prefectureCode: '13', municipalityCode: '13101', marketArea: null, totalRooms: 100 }
const today = new Date('2026-12-18T00:00:00Z')
const emptyFindings = { events: [], newHotelOpenings: [], marketSignals: [] }

describe('collectExternalFactors', () => {
  it('Web検索の上限をAPIリクエストごとではなく1回の収集で数える', async () => {
    const calls: Array<{ tools?: Array<{ name?: string; type?: string; max_uses?: number | null }> }> = []
    let n = 0
    const client: MessagesClient = {
      create: (async (params: { tools?: Array<{ name?: string; type?: string; max_uses?: number | null }> }) => {
        calls.push(params)
        n++
        if (n === 1) {
          return {
            model: 'claude-opus-5-5',
            stop_reason: 'pause_turn',
            content: [{ type: 'text', text: '検索中' }],
            usage: { input_tokens: 1, output_tokens: 1, server_tool_use: { web_search_requests: 8 } },
          }
        }
        return {
          model: 'claude-opus-5-5',
          stop_reason: 'tool_use',
          content: [{ type: 'tool_use', id: 'tu_1', name: 'submit_findings', input: emptyFindings }],
          usage: { input_tokens: 1, output_tokens: 1, server_tool_use: { web_search_requests: 0 } },
        }
      }) as unknown as MessagesClient['create'],
    }

    const result = await collectExternalFactors(client, hotel, today, { maxSearches: 8 })

    expect(result.webSearches).toBe(8)
    expect(calls).toHaveLength(2)
    expect(calls[0].tools?.some((tool) => tool.type === 'web_search_20260209' && tool.max_uses === 8)).toBe(true)
    expect(calls[1].tools?.some((tool) => tool.type === 'web_search_20260209')).toBe(false)
  })
})
