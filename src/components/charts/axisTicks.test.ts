import { describe, expect, it } from 'vitest'
import { dateLabels, linearTicks, logTicks, tickLabels, valueScale } from './axisTicks'

describe('linearTicks', () => {
  it('takes three or four round values around the data', () => {
    expect(linearTicks(18_600, 24_100)).toEqual([17_500, 20_000, 22_500, 25_000])
    expect(linearTicks(0, 87_690_000)).toEqual([0, 30_000_000, 60_000_000, 90_000_000])
  })

  it('keeps the data inside and gives at least three values', () => {
    for (const [lo, hi] of [[1, 1.0001], [-0.32, 0], [99, 101], [5, 5], [0, 0], [-3, 7], [12_000, 13_800]] as const) {
      const ticks = linearTicks(lo, hi)
      expect(ticks.length).toBeGreaterThanOrEqual(3)
      expect(ticks.length).toBeLessThanOrEqual(4)
      expect(ticks[0]!).toBeLessThanOrEqual(lo)
      expect(ticks.at(-1)!).toBeGreaterThanOrEqual(hi)
    }
  })
})

describe('linearTicks without a number', () => {
  it('still gives a scale rather than searching for one', () => {
    expect(linearTicks(Number.NaN, 1)).toEqual([0, 1, 2])
    expect(linearTicks(0, Number.POSITIVE_INFINITY)).toEqual([0, 1, 2])
  })
})

describe('logTicks', () => {
  it('takes three or four values of the 1-2-5 grid inside the bounds', () => {
    expect(logTicks(10_000_000, 100_000_000)).toEqual([10_000_000, 20_000_000, 50_000_000, 100_000_000])
    expect(logTicks(1_000, 2_000_000).length).toBeGreaterThanOrEqual(3)
    expect(logTicks(1_000, 2_000_000).length).toBeLessThanOrEqual(4)
  })

  it('uses round values between when the bounds hold fewer than three grid values', () => {
    const ticks = logTicks(1_000, 2_000)
    expect(ticks.length).toBeGreaterThanOrEqual(3)
    expect(ticks.every((t) => t >= 1_000 && t <= 2_000)).toBe(true)
  })
})

describe('logTicks over any range', () => {
  it('gives three or four values inside the bounds', () => {
    expect(logTicks(10_000_000, 45_000_000).length).toBeGreaterThanOrEqual(3)
    for (const low of [1, 1.5, 2, 3, 4.5, 7, 9]) {
      for (const ratio of [1.01, 1.3, 2, 2.5, 4, 4.5, 6, 11, 30, 120, 999, 40_000]) {
        const min = low * 1_000_000
        const ticks = logTicks(min, min * ratio)
        expect({ low, ratio, count: ticks.length >= 3 && ticks.length <= 4 }).toEqual({ low, ratio, count: true })
        expect(ticks.every((t) => t >= min * (1 - 1e-9) && t <= min * ratio * (1 + 1e-9))).toBe(true)
      }
    }
  })
})

describe('tickLabels', () => {
  it('writes won in 만 and 억, dollars with $, K and M', () => {
    expect(tickLabels([0, 30_000_000, 80_000_000], 'KRW')).toEqual(['0', '3,000만', '8,000만'])
    expect(tickLabels([500_000_000, 1_000_000_000], 'KRW')).toEqual(['5억', '10억'])
    expect(tickLabels([0, 6_000, 12_000], 'USD')).toEqual(['0', '$6K', '$12K'])
    expect(tickLabels([100, 150], 'USD')).toEqual(['$100', '$150'])
    expect(tickLabels([1_000_000, 2_500_000], 'USD')).toEqual(['$1M', '$2.5M'])
  })

  it('writes shares and rates as percent, and plain numbers grouped, with a real minus', () => {
    expect(tickLabels([-0.4, -0.2, 0], 'pct')).toEqual(['−40%', '−20%', '0%'])
    expect(tickLabels([3, 3.5], 'rate')).toEqual(['3%', '3.5%'])
    expect(tickLabels([6_000, 7_500], 'number')).toEqual(['6,000', '7,500'])
  })

  it('adds digits in a narrow range so that no two values read the same', () => {
    expect(tickLabels([100_000_000, 100_050_000, 100_100_000], 'KRW')).toEqual(['1억', '1.0005억', '1.001억'])
    expect(tickLabels([12_000, 12_020, 12_040], 'USD')).toEqual(['$12K', '$12.02K', '$12.04K'])
  })
})

describe('valueScale', () => {
  it('writes a word at every grid value, wherever the last value lies', () => {
    expect(valueScale({ lo: 0, hi: 30_000_000, unit: 'KRW' }).labels).toEqual(['0', '1,000만', '2,000만', '3,000만'])
    expect(valueScale({ lo: -0.32, hi: 0, unit: 'pct' }).labels.at(-1)).toBe('0%')
  })

  it('takes no negative value when the data has none, even when every value is 0', () => {
    for (const unit of ['KRW', 'USD', 'number'] as const) {
      const scale = valueScale({ lo: 0, hi: 0, unit })
      expect(scale.min).toBe(0)
      expect(scale.ticks.length).toBeGreaterThanOrEqual(3)
    }
  })

  it('places a log scale inside its bounds', () => {
    const scale = valueScale({ lo: 1_000, hi: 100_000, unit: 'USD', log: true })
    expect(scale.min).toBe(1_000)
    expect(scale.max).toBe(100_000)
    expect(scale.labels.filter(Boolean).length).toBeGreaterThanOrEqual(3)
  })
})

describe('dateLabels', () => {
  it('writes the coarsest words that tell the days apart', () => {
    expect(dateLabels(['2000-01-01', '2009-06-01', '2020-01-01'])).toEqual(['2000', '2009', '2020'])
    expect(dateLabels(['2000-06-01', '2000-08-01', '2000-12-01'])).toEqual(['6월', '8월', '12월'])
    expect(dateLabels(['2000-01-03', '2000-01-04', '2000-01-05'])).toEqual(['1월 3일', '1월 4일', '1월 5일'])
    expect(dateLabels(['1999-06-20', '1999-10-01', '2000-01-05'])).toEqual(['1999.06', '1999.10', '2000.01'])
  })
})
