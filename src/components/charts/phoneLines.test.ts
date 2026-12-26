import { describe, expect, it } from 'vitest'
import type { ChartTheme } from '../../lib/theme'
import { dateToUtc } from './chartBase'
import { chartIndices, type DataZone, type ZoomRange } from './dataZones'
import { phoneTimeAxis, spanEdges, splitByRecord } from './phoneLines'

const zone = (start: string, level: DataZone['level']): DataZone => ({ level, start, end: start, startIndex: 0, endIndex: 0, assets: [] })
const dates = ['2000-01-01', '2000-01-02', '2000-01-03', '2000-01-04']
const points = dates.map((_, i): [number, number] => [i, i])

/** Which of the two lines draws each step between neighbouring days: exactly one of them must. */
function steps(zones: DataZone[]): string[] {
  const { real, replaced } = splitByRecord(points, dates, zones)
  return [1, 2, 3].map((i) => {
    const drawn = (line: typeof real): boolean => line.some(([time, value], k) => time === i - 1 && value !== null && line[k + 1]?.[0] === i && line[k + 1]![1] !== null)
    return [drawn(real) ? 'solid' : '', drawn(replaced) ? 'dashed' : ''].join('')
  })
}

describe('splitByRecord', () => {
  it('draws the step into the first real day solid, without a hole', () => {
    expect(steps([zone('2000-01-01', 'PROXY_ASSET'), zone('2000-01-03', 'ACTUAL_ETF')])).toEqual(['dashed', 'solid', 'solid'])
  })

  it('draws the step into the first replaced day dashed, only once', () => {
    expect(steps([zone('2000-01-01', 'ACTUAL_ETF'), zone('2000-01-03', 'PROXY_ASSET')])).toEqual(['solid', 'dashed', 'dashed'])
  })

  it('breaks a line whose two days are on it while the step between them is not', () => {
    expect(steps([zone('2000-01-01', 'ACTUAL_ETF'), zone('2000-01-03', 'PROXY_ASSET'), zone('2000-01-04', 'ACTUAL_ETF')])).toEqual(['solid', 'dashed', 'solid'])
  })

  it('keeps one real day between two replaced spans', () => {
    expect(steps([zone('2000-01-01', 'PROXY_ASSET'), zone('2000-01-02', 'ACTUAL_ETF'), zone('2000-01-03', 'PROXY_ASSET')])).toEqual(['solid', 'dashed', 'dashed'])
  })
})

const day = (i: number): string => new Date(Date.UTC(2000, 0, 1) + i * 86_400_000).toISOString().slice(0, 10)

describe('spanEdges', () => {
  it('keeps a replaced span of a few days through the thinning', () => {
    const dates = Array.from({ length: 6000 }, (_, i) => day(i))
    const span = (startIndex: number, level: DataZone['level']): DataZone => ({ ...zone(day(startIndex), level), startIndex })
    const zones = [span(0, 'ACTUAL_ETF'), span(3001, 'PROXY_ASSET'), span(3004, 'ACTUAL_ETF')]
    const indices = chartIndices(dates.length, [new Float64Array(dates.length).fill(1)], { from: 0, to: dates.length - 1 }, spanEdges(zones))
    expect(indices).toEqual(expect.arrayContaining([3000, 3001, 3003, 3004]))
  })
})

describe('phoneTimeAxis', () => {
  const theme = { axisText: '#000' } as ChartTheme
  const days = (first: string, last: string): string[] => {
    const out: string[] = []
    for (let t = dateToUtc(first); t <= dateToUtc(last); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10))
    return out
  }
  const written = (first: string, last: string, range: ZoomRange | null = null, width = 300): string[] => {
    const { customValues, formatter } = phoneTimeAxis(theme, days(first, last), range, width).axisLabel
    return customValues.map(formatter)
  }

  it('writes years when the three differ', () => {
    expect(written('2000-01-01', '2020-01-01')).toEqual(['2000', '2009', '2020'])
  })

  it('writes months rather than the same year twice', () => {
    expect(written('2019-03-01', '2020-03-01')).toEqual(['2019.03', '2019.08', '2020.03'])
  })

  it('writes days when the months would repeat', () => {
    expect(written('2019-03-04', '2019-03-20')).toEqual(['3월 4일', '3월 12일', '3월 20일'])
  })

  it('leaves out the middle word, not an end, when there is no room for three', () => {
    expect(written('2000-01-01', '2020-01-01', null, 100)).toEqual(['2000', '2020'])
  })

  it('puts the first and last words where the zoom starts and ends, not on a day before it', () => {
    const dates = days('2000-01-01', '2000-12-31')
    const [t0, t1] = [dateToUtc(dates[0]!), dateToUtc(dates.at(-1)!)]
    const { customValues } = phoneTimeAxis(theme, dates, { start: 10.3, end: 60.7 }, 300).axisLabel
    expect(customValues[0]).toBeGreaterThanOrEqual(t0 + (t1 - t0) * 0.103 - 1)
    expect(customValues[2]).toBeLessThanOrEqual(t0 + (t1 - t0) * 0.607 + 1)
  })

  it('writes all three words after a drag, whose ends fall between two days', () => {
    const { customValues, formatter } = phoneTimeAxis(theme, days('2000-01-01', '2014-12-31'), { start: 33.333333, end: 80.1234567 }, 300).axisLabel
    // ECharts hands the values back rounded to the millisecond.
    expect(customValues.map((value) => formatter(Math.round(value)))).toEqual(['2004', '2008', '2012'])
  })
})
