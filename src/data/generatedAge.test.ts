import { describe, expect, it } from 'vitest'
import { staleGeneratedAge } from './generatedAge'

describe('staleGeneratedAge', () => {
  const generatedAt = '2025-01-03T22:00:00Z'

  it('does not warn at exactly three days', () => {
    expect(staleGeneratedAge(generatedAt, Date.parse('2025-01-06T22:00:00Z'))).toBeNull()
  })

  it('warns just beyond three days and reports whole days', () => {
    expect(staleGeneratedAge(generatedAt, Date.parse('2025-01-06T22:00:00.001Z'))).toBe(3)
  })
})
