import { describe, expect, it } from 'vitest'
import { dayNumberOf, daysFromCivil, lowerBound, upperBound } from './dates'

describe('day numbers', () => {
  it('counts days since 1970-01-01 without a Date', () => {
    expect(dayNumberOf('1970-01-01')).toBe(0)
    expect(dayNumberOf('1970-01-02')).toBe(1)
    expect(dayNumberOf('1969-12-31')).toBe(-1)
    expect(dayNumberOf('2000-01-03')).toBe(10959)
    expect(dayNumberOf('2000-03-01') - dayNumberOf('2000-02-28')).toBe(2) // 2000 is a leap year
    expect(dayNumberOf('1900-03-01') - dayNumberOf('1900-02-28')).toBe(1) // 1900 is not
    expect(dayNumberOf('2026-11-05') - dayNumberOf('2026-11-04')).toBe(1)
  })

  it('agrees with Date.UTC over the whole range the data can cover', () => {
    for (let y = 1990; y <= 2040; y += 1) {
      for (const [m, d] of [[1, 1], [2, 28], [3, 1], [6, 30], [12, 31]] as const) {
        expect(daysFromCivil(y, m, d)).toBe(Date.UTC(y, m - 1, d) / 86_400_000)
      }
    }
  })
})

describe('range search', () => {
  const dates = ['2020-01-02', '2020-01-03', '2020-01-06', '2020-01-07']

  it('lowerBound is the first date on or after, upperBound the first date after', () => {
    expect(lowerBound(dates, '2020-01-03')).toBe(1)
    expect(upperBound(dates, '2020-01-03')).toBe(2)
    // A weekend date sits between two trading days.
    expect(lowerBound(dates, '2020-01-04')).toBe(2)
    expect(upperBound(dates, '2020-01-04')).toBe(2)
  })

  it('handles dates outside the calendar', () => {
    expect(lowerBound(dates, '1999-12-31')).toBe(0)
    expect(upperBound(dates, '1999-12-31')).toBe(0)
    expect(lowerBound(dates, '2021-01-01')).toBe(4)
    expect(upperBound(dates, '2021-01-01')).toBe(4)
    expect(lowerBound([], '2020-01-01')).toBe(0)
  })
})
