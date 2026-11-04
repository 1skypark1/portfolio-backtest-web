import { describe, expect, it } from 'vitest'
import { resolvePeriod, yearsBefore } from './period'

const dates = ['2000-01-03', '2008-01-02', '2015-01-02', '2016-02-29', '2016-03-01', '2024-02-29', '2025-02-28', '2025-03-03', '2026-02-27']
const base = { customStart: '', customEnd: '' }

describe('resolvePeriod', () => {
  it('snaps fixed presets to the first trading day', () => {
    expect(resolvePeriod({ ...base, periodPreset: 'from2008' }, dates)).toEqual({ start: '2008-01-02', end: '2026-02-27' })
    expect(resolvePeriod({ ...base, periodPreset: 'all' }, dates).start).toBe('2000-01-03')
  })

  it('counts recent years back from the last data day and moves forward to a trading day', () => {
    // 2026-02-27 minus 1 year is 2025-02-27, a non-listed day, so the next listed day is 2025-02-28.
    expect(resolvePeriod({ ...base, periodPreset: 'last1y' }, dates).start).toBe('2025-02-28')
  })

  it('leaves custom dates as typed so the engine can report adjustments', () => {
    expect(resolvePeriod({ periodPreset: 'custom', customStart: '2010-01-01', customEnd: '2011-01-01' }, dates)).toEqual({ start: '2010-01-01', end: '2011-01-01' })
  })

  it('falls back to the full range for blank custom dates', () => {
    expect(resolvePeriod({ ...base, periodPreset: 'custom' }, dates)).toEqual({ start: '2000-01-03', end: '2026-02-27' })
  })
})

describe('yearsBefore', () => {
  it('turns 29 February into a real date', () => {
    expect(yearsBefore('2024-02-29', 1)).toBe('2023-02-28')
    expect(yearsBefore('2024-02-29', 4)).toBe('2020-02-29')
  })
})
