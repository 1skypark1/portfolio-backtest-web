import { describe, expect, it } from 'vitest'
import type { ChartTheme } from '../../lib/theme'
import { phoneSeries } from './ForecastChart'
import type { ChartPoint } from './resultModel'

const theme = { accent: '#00f', surface: '#fff', textMuted: '#666', textSecondary: '#666', text: '#000', axisText: '#666', gridLine: '#eee', font: 'sans' } as ChartTheme
const bands = (v: number) => ({ p5: v, p25: v, p50: v, p75: v, p95: v })
const points: ChartPoint[] = Array.from({ length: 56 }, (_, i) => ({ label: i === 0 ? '지금' : `${35 + i}세`, bands: bands(1e8), investment: bands(1e8), loweredMedian: 1e8, principalMedian: 1e8, netWorthMedian: 1e8, failedPaths: 0 }))
const until = (end: number): (number | null)[] => points.map((_, i) => (i <= end ? 1e8 : null))

interface Series {
  id?: string
  data?: unknown[]
  markLine?: { label: { formatter: string } }
}
function look({ middle = until(55), low = until(55), age = 55, width = 390 } = {}) {
  const { series, ages } = phoneSeries(points, 'spendable', 0, middle, low, age, null, theme, width)
  const all = series as unknown as Series[]
  const written = points.flatMap((p, i) => (ages.axisLabel.interval(i) ? [p.label] : []))
  return { ids: all.map((s) => s.id), written, retirement: all.find((s) => s.id === 'p50')!.markLine!.label.formatter, all }
}

describe('the ends of the two lines of the phone forecast', () => {
  it('fills the dot of a middle line that reaches the end, with no ring', () => {
    expect(look().ids).toContain('p50-last')
    expect(look().ids).not.toContain('p50-cut')
    expect(look().ids).not.toContain('p5-cut')
  })

  it('leaves an open ring where the middle line stops short, and no filled dot', () => {
    const { ids } = look({ middle: until(30) })
    expect(ids).toContain('p50-cut')
    expect(ids).not.toContain('p50-last')
  })

  it('leaves an open ring where the lower 5% line stops short', () => {
    expect(look({ low: until(30) }).ids).toContain('p5-cut')
  })
})

describe('the retirement age of the phone forecast', () => {
  it('stands under the chart when there is room, and the vertical line says only 은퇴', () => {
    const { written, retirement } = look()
    expect(written).toContain('55세')
    expect(retirement).toBe('은퇴')
  })

  it('is said on the vertical line when it has no room under the chart', () => {
    const { written, retirement } = look({ age: 38 })
    expect(written).not.toContain('38세')
    expect(written).toEqual(expect.arrayContaining(['지금', '90세']))
    expect(retirement).toBe('38세 은퇴')
  })
})

describe('the names of the two lines', () => {
  // They are said under the chart, where they cannot meet on a short phone.
  it('are not written on the chart', () => {
    expect(look({ low: until(30) }).ids).not.toContain('p50-name')
    expect(look({ low: until(30) }).ids).not.toContain('p5-name')
  })
})
