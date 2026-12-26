import { describe, expect, it } from 'vitest'
import type { ChartTheme } from '../../lib/theme'
import { namePlace, phoneSeries } from './ForecastChart'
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

describe('the name of a line by its end', () => {
  const measure = (word: string): number => word.length * 20
  const place = (x: number, ruleX: number | null) => namePlace('하위 5%', x, ruleX, 200, measure)

  it('stands before the end of the line', () => {
    expect(place(150, null)).toEqual({ text: '하위 5%', align: 'right', dx: -4 })
    expect(place(150, 20)).toEqual({ text: '하위 5%', align: 'right', dx: -4 })
  })

  it('breaks into two lines rather than lie on the retirement line', () => {
    expect(place(140, 70)).toEqual({ text: '하위\n5%', align: 'right', dx: -4 })
  })

  it('goes after the end when there is no room before it', () => {
    expect(place(60, 40)).toEqual({ text: '하위 5%', align: 'left', dx: 6 })
  })
})

describe('the two names where both lines end at one place', () => {
  const nameOf = (all: Series[], id: string) => (all.find((s) => s.id === id)!.data![0] as { label: { position: [number, number]; lineHeight: number } }).label

  it('puts the lower 5% name above the middle one rather than on it', () => {
    const { all } = look({ middle: until(30), low: until(30) })
    const [middle, low] = [nameOf(all, 'p50-name'), nameOf(all, 'p5-name')]
    expect(low.position[1] + low.lineHeight).toBeLessThanOrEqual(middle.position[1])
  })

  it('leaves it by its own line when the two end apart', () => {
    const { all } = look({ low: until(20) })
    expect(nameOf(all, 'p5-name').position[1]).toBe(nameOf(all, 'p50-name').position[1])
  })
})
