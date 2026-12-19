import { describe, expect, it, vi, afterEach } from 'vitest'
import { captureRecomputeFailureMessage } from './captureRecomputeService.js'
import { logger } from '../utils/logger.js'

afterEach(() => vi.restoreAllMocks())

describe('captureRecomputeFailureMessage', () => {
  it('DBに残す照会IDと同じIDでエラーをサーバーログへ出す', () => {
    const spy = vi.spyOn(logger, 'error').mockImplementation(() => undefined)
    const error = new Error('provider failed')

    const message = captureRecomputeFailureMessage(error, { captureId: 'capture-1', hotelId: 'hotel-1' })

    const reference = message.match(/照会ID: ([0-9a-f-]{36})$/)?.[1]
    expect(spy.mock.calls[0][0]).not.toHaveProperty('err')
    expect(JSON.stringify(spy.mock.calls)).not.toContain(error.message)
    expect(reference).toBeTruthy()
    expect(spy).toHaveBeenCalledWith(
      expect.objectContaining({ category: 'other', captureId: 'capture-1', hotelId: 'hotel-1', reference }),
      '受信後の再計算に失敗しました',
    )
  })
})
