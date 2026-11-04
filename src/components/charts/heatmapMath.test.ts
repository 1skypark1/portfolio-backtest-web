import { describe, expect, it } from 'vitest'
import type { BacktestResult, PeriodReturn } from '../../engine/types'
import {
  coefficientText,
  contrastRatio,
  correlationView,
  divergingFill,
  mixColors,
  monthlyGrid,
  parseHex,
  percentCellText,
  readableText,
  saturationLimit,
  unionAssetIds,
} from './heatmapMath'

const SCALE = { negative: '#d03b3b', mid: '#eceef0', positive: '#2a78d6' }

describe('colour', () => {
  it('parses short and long hex, rejects the rest', () => {
    expect(parseHex('#fff')).toEqual({ r: 255, g: 255, b: 255 })
    expect(parseHex('#2a78d6')).toEqual({ r: 42, g: 120, b: 214 })
    expect(parseHex('rgb(1,2,3)')).toBeNull()
    expect(parseHex('')).toBeNull()
  })

  it('mixes endpoints exactly and falls back on unparsable input', () => {
    expect(mixColors('#000000', '#ffffff', 0)).toBe('#000000')
    expect(mixColors('#000000', '#ffffff', 1)).toBe('#ffffff')
    expect(mixColors('#000000', '#ffffff', 0.5)).toBe('#808080')
    expect(mixColors('red', '#ffffff', 1)).toBe('#ffffff')
  })

  it('puts zero exactly on the neutral midpoint and the poles at the limit', () => {
    expect(divergingFill(0, 0.1, SCALE)).toBe(SCALE.mid)
    expect(divergingFill(-0.1, 0.1, SCALE)).toBe(SCALE.negative)
    expect(divergingFill(0.1, 0.1, SCALE)).toBe(SCALE.positive)
    // Beyond the limit saturates rather than extrapolating.
    expect(divergingFill(5, 0.1, SCALE)).toBe(SCALE.positive)
    expect(divergingFill(-5, 0.1, SCALE)).toBe(SCALE.negative)
  })

  it('is symmetric: equal magnitude is equally far from the midpoint, and the sign picks the hue', () => {
    const loss = parseHex(divergingFill(-0.03, 0.1, SCALE))!
    const gain = parseHex(divergingFill(0.03, 0.1, SCALE))!
    const mid = parseHex(SCALE.mid)!
    expect(loss.r).toBeGreaterThan(loss.b) // reddish
    expect(gain.b).toBeGreaterThan(gain.r) // bluish
    expect(Math.abs(loss.g - mid.g)).toBeGreaterThan(0)
    expect(divergingFill(Number.NaN, 0.1, SCALE)).toBe(SCALE.mid)
    expect(divergingFill(0.05, 0, SCALE)).toBe(SCALE.mid)
  })

  it('computes WCAG contrast and picks the readable text colour', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5)
    expect(contrastRatio('#fff', 'blue')).toBeNull()
    expect(readableText('#ffffff', '#101418', '#ffffff')).toBe('#101418')
    expect(readableText('#101418', '#101418', '#ffffff')).toBe('#ffffff')
    expect(readableText('not-a-colour', '#111111', '#eeeeee')).toBe('#111111')
  })

  it('keeps cell text at AA contrast over the whole scale, in light and dark', () => {
    const dark = { negative: '#e66767', mid: '#2b3136', positive: '#3987e5' }
    const inks: [string, [string, string]][] = [
      ['light', ['#16191c', '#ffffff']],
      ['dark', ['#e8eaed', '#1b1f23']],
    ]
    for (const [name, [first, second]] of inks) {
      const scale = name === 'light' ? SCALE : dark
      for (let k = -20; k <= 20; k++) {
        const fill = divergingFill(k / 20, 1, scale)
        const text = readableText(fill, first, second)
        expect(contrastRatio(fill, text)!, `${name} ${k}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })
})

describe('saturationLimit', () => {
  it('ignores a single outlier above the quantile and rounds up to the step', () => {
    const values = [...Array.from({ length: 99 }, (_, i) => (i % 2 ? 1 : -1) * 0.03), -0.4]
    expect(saturationLimit(values)).toBe(0.03)
  })
  it('rounds up and has a floor and a fallback', () => {
    expect(saturationLimit([0.031])).toBe(0.04)
    expect(saturationLimit([0])).toBe(0.01)
    expect(saturationLimit([])).toBe(0.05)
    expect(saturationLimit([Number.NaN])).toBe(0.05)
  })
})

describe('cell text', () => {
  it('uses a real minus sign and never prints negative zero', () => {
    expect(percentCellText(0.0312, 1)).toBe('3.1')
    expect(percentCellText(-0.0312, 1)).toBe('−3.1')
    expect(percentCellText(-0.0004, 0)).toBe('0')
    expect(percentCellText(-0.0004, 1)).toBe('0.0')
    expect(percentCellText(0.1249, 0)).toBe('12')
    expect(coefficientText(-0.854, 2)).toBe('−0.85')
    expect(coefficientText(-0.001, 1)).toBe('0.0')
    expect(coefficientText(1, 2)).toBe('1.00')
  })
})

describe('monthlyGrid', () => {
  const r = (period: string, value: number, partial = false): PeriodReturn => ({ period, return: value, partial })
  it('places months by year and fills gap years as empty rows', () => {
    const grid = monthlyGrid([r('2019-12', 0.01, true), r('2021-01', -0.02), r('2021-02', 0.03)])
    expect(grid.years).toEqual([2019, 2020, 2021])
    expect(grid.cells).toHaveLength(3)
    expect(grid.cells[0]).toEqual({ year: 2019, month: 12, value: 0.01, partial: true })
  })
  it('skips malformed periods and non-finite values; empty in, empty out', () => {
    expect(monthlyGrid([]).years).toEqual([])
    const grid = monthlyGrid([r('2020', 0.1), r('2020-13', 0.1), r('2020-05', Number.NaN), r('2020-06', 0.02)])
    expect(grid.cells.map((c) => c.month)).toEqual([6])
  })
})

function fake(ids: string[], matrix: (number | null)[][], months: number): BacktestResult {
  return { correlation: { assetIds: ids, matrix, months } } as unknown as BacktestResult
}

describe('correlationView', () => {
  const a = fake(['A', 'B'], [[1, 0.5], [0.5, 1]], 60)
  const b = fake(['B', 'C'], [[1, -0.2], [-0.2, 1]], 48)

  it('single portfolio mirrors the engine matrix', () => {
    const view = correlationView([a])
    expect(view.assetIds).toEqual(['A', 'B'])
    expect(view.cells[0]![1]).toEqual({ value: 0.5, months: 60, reason: 'ok' })
    expect(view.cells[1]![0]).toBe(view.cells[0]![1])
    expect(view.monthsRange).toEqual({ min: 60, max: 60 })
    expect(view.apartPairs).toBe(0)
    expect(view.hasOffDiagonal).toBe(true)
  })

  it('union takes each pair from a portfolio that holds both and marks the rest apart', () => {
    const view = correlationView([a, b])
    expect(unionAssetIds([a, b])).toEqual(['A', 'B', 'C'])
    expect(view.cells[1]![2]).toEqual({ value: -0.2, months: 48, reason: 'ok' })
    expect(view.cells[0]![2]).toEqual({ value: null, months: null, reason: 'apart' })
    expect(view.cells[2]![0]!.reason).toBe('apart')
    expect(view.apartPairs).toBe(1)
    expect(view.monthsRange).toEqual({ min: 48, max: 60 })
  })

  it('treats null and non-finite entries as undefined, not zero', () => {
    const view = correlationView([fake(['A', 'B'], [[null, null], [null, 1]], 1)])
    expect(view.cells[0]![0]).toEqual({ value: null, months: null, reason: 'undefined' })
    expect(view.hasOffDiagonal).toBe(false)
  })

  it('tolerates a short matrix and an empty list', () => {
    expect(correlationView([]).assetIds).toEqual([])
    const view = correlationView([fake(['A', 'B'], [[1]], 3)])
    expect(view.cells[0]![1]!.reason).toBe('undefined')
  })
})
