import { describe, expect, it } from 'vitest'
import type { DataZone } from './dataZones'
import { splitByRecord } from './phoneLines'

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
