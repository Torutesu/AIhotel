import { describe, expect, it } from 'vitest'
import { hasValidMunicipalityCheckDigit } from '@shared/validation'

describe('全国地方公共団体コードの検査数字', () => {
  it('正しい検査数字を受け付け、違う末尾を落とす', () => {
    expect(hasValidMunicipalityCheckDigit('131016')).toBe(true)
    expect(hasValidMunicipalityCheckDigit('131010')).toBe(false)
    expect(hasValidMunicipalityCheckDigit('13101')).toBe(false)
  })
})
