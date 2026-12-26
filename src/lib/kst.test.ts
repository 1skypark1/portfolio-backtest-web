import { describe, expect, it } from 'vitest'
import { kstLong } from './kst'

describe('kstLong', () => {
  it('writes a server UTC time as the day and the time in Seoul', () => {
    expect(kstLong('2000-01-10T00:00:00.000Z')).toBe('2000-01-10 09:00')
    expect(kstLong('2000-12-31T15:00:00.000Z')).toBe('2001-01-01 00:00')
    expect(kstLong(undefined)).toBe('없음')
    expect(kstLong('not a time')).toBe('없음')
  })
})
