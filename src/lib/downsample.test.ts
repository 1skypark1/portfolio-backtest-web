import { describe, expect, it } from 'vitest'
import { downsampleIndices, takeIndices } from './downsample'

function wave(n: number, seed: number): Float64Array {
  const out = new Float64Array(n)
  let x = 100
  for (let i = 0; i < n; i++) {
    x *= 1 + Math.sin(i * 0.37 + seed) * 0.01 + Math.cos(i * 0.011 * (seed + 1)) * 0.004
    out[i] = x
  }
  return out
}

function extremes(values: ArrayLike<number>): { min: number; max: number } {
  let min = Infinity
  let max = -Infinity
  for (let i = 0; i < values.length; i++) {
    min = Math.min(min, values[i]!)
    max = Math.max(max, values[i]!)
  }
  return { min, max }
}

describe('downsampleIndices', () => {
  it('returns every index when the series already fits', () => {
    expect(downsampleIndices(5, [[1, 2, 3, 4, 5]], { maxPoints: 10 })).toEqual([0, 1, 2, 3, 4])
  })

  it('stays under the limit, sorted and unique, and keeps both ends', () => {
    const series = [wave(6750, 1), wave(6750, 2), wave(6750, 3), wave(6750, 4), wave(6750, 5), wave(6750, 6), wave(6750, 7), wave(6750, 8)]
    const indices = downsampleIndices(6750, series, { maxPoints: 1000 })
    expect(indices.length).toBeLessThanOrEqual(1000)
    expect(indices[0]).toBe(0)
    expect(indices[indices.length - 1]).toBe(6749)
    for (let i = 1; i < indices.length; i++) expect(indices[i]!).toBeGreaterThan(indices[i - 1]!)
  })

  it('never loses the extreme of any series on a shared index list', () => {
    const series = [wave(6750, 1), wave(6750, 2), wave(6750, 3), wave(6750, 4)]
    const indices = downsampleIndices(6750, series, { maxPoints: 500 })
    for (const values of series) {
      const kept = takeIndices(values, indices)
      expect(extremes(kept)).toEqual(extremes(values))
    }
  })

  it('keeps a one-day spike that bucketing alone would average away', () => {
    const values = new Float64Array(5000).fill(1)
    values[3217] = -0.5
    expect(downsampleIndices(5000, [values], { maxPoints: 100 })).toContain(3217)
  })

  it('keeps requested indices on top of the limit', () => {
    const indices = downsampleIndices(1000, [wave(1000, 1)], { maxPoints: 50, keep: [333, 334] })
    expect(indices).toContain(333)
    expect(indices).toContain(334)
  })

  it('re-picks inside a zoomed range', () => {
    const indices = downsampleIndices(6750, [wave(6750, 1)], { maxPoints: 200, from: 1000, to: 2000 })
    expect(indices[0]).toBe(1000)
    expect(indices[indices.length - 1]).toBe(2000)
    expect(indices.every((i) => i >= 1000 && i <= 2000)).toBe(true)
  })

  it('does not modify the input', () => {
    const values = wave(3000, 1)
    const copy = values.slice()
    downsampleIndices(3000, [values], { maxPoints: 100 })
    expect(values).toEqual(copy)
  })
})
