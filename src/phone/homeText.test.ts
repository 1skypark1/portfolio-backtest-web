import { describe, expect, it } from 'vitest'
import { dayText, deadlineText, readText, roundWhole } from './homeText'

describe('roundWhole', () => {
  it('rounds a decimal string half away from zero, without going through a float', () => {
    expect(roundWhole('51250.00')).toBe('51250')
    expect(roundWhole('70725000.5')).toBe('70725001')
    expect(roundWhole('999.5')).toBe('1000')
    expect(roundWhole('0.49')).toBe('0')
    expect(roundWhole('123456789012345678.5')).toBe('123456789012345679')
    expect(roundWhole('-1.5')).toBe('-2')
    expect(roundWhole('-0.4')).toBe('0')
  })

  it('leaves what is not a decimal as it is', () => {
    expect(roundWhole('n/a')).toBe('n/a')
  })
})

describe('deadlineText', () => {
  // 2026-12-26 23:30 in Seoul.
  const now = new Date('2026-12-26T14:30:00Z')

  it('says today or tomorrow by the date in Korea', () => {
    expect(deadlineText('2026-12-26T14:50:00Z', now)).toBe('오늘 23:50')
    // Still the 26th in UTC, already the 27th in Seoul.
    expect(deadlineText('2026-12-26T20:50:00Z', now)).toBe('내일 05:50')
  })

  it('writes the date when it is neither, and the year when that differs', () => {
    expect(deadlineText('2026-12-29T20:50:00Z', now)).toBe('12월 30일 05:50')
    expect(deadlineText('2026-12-25T20:50:00Z', new Date('2026-12-27T01:00:00Z'))).toBe('12월 26일 05:50')
    expect(deadlineText('2027-01-04T20:50:00Z', now)).toBe('2027년 1월 5일 05:50')
  })

  it('says 없음 for a time it cannot read', () => {
    expect(deadlineText('later', now)).toBe('없음')
  })
})

describe('readText', () => {
  const now = new Date('2026-12-26T14:30:00Z')

  it('writes the time alone today and the date on any other day in Korea', () => {
    expect(readText('2026-12-26T00:00:00Z', now)).toBe('09:00')
    expect(readText('2026-12-25T00:00:00Z', now)).toBe('12월 25일 09:00')
    expect(readText('2025-12-26T00:00:00Z', now)).toBe('2025년 12월 26일 09:00')
    expect(readText('', now)).toBe('없음')
  })
})

describe('dayText', () => {
  it('writes a day as the month and day, with the year when asked', () => {
    expect(dayText('2026-06-01', false)).toBe('6월 1일')
    expect(dayText('2025-11-28', true)).toBe('2025년 11월 28일')
  })
})
