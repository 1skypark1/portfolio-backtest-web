import { describe, expect, it } from 'vitest'
import type { DataLevel, Segment } from '../../engine/types'
import {
  allActual,
  chartIndices,
  computeDataZones,
  drawdownFloor,
  drawdownStep,
  indexOfDate,
  isZoomed,
  logAxisBounds,
  parseZoomEvent,
  PERIOD_SHORTCUTS,
  rangeToIndices,
  prefersLog,
  replacedSummary,
  resolveShortcut,
  retainZoomRange,
  uniqueNames,
  valueRatio,
  yearEndIndices,
  yearlyMinimum,
  zoneAt,
  zoneMarks,
  zoneRows,
  zonesForRuns,
} from './dataZones'
import type { ChartTheme } from '../../lib/theme'

const seg = (start: string, end: string, level: DataLevel): Segment => ({ start, end, level, sourceId: 's', sourceLabel: 's' })

// Ten trading days across a year end.
const dates = ['2019-12-26', '2019-12-27', '2019-12-30', '2019-12-31', '2020-01-02', '2020-01-03', '2020-01-06', '2020-01-07', '2020-01-08', '2020-01-09']

describe('zones for lines drawn together', () => {
  const segments: Record<string, Segment[]> = {
    REAL: [seg('2019-12-26', '2020-01-09', 'ACTUAL_ETF')],
    MADE: [seg('2019-12-26', '2020-01-02', 'SYNTHETIC'), seg('2020-01-03', '2020-01-09', 'ACTUAL_ETF')],
  }
  const of = (id: string): Segment[] | undefined => segments[id]
  const run = (...assetIds: string[]) => ({ dates, assetIds })

  it('keeps the synthetic zone when a real line is listed first', () => {
    const zones = zonesForRuns([run('REAL'), run('MADE')], of)
    expect(zones.map((z) => [z.level, z.start, z.end])).toEqual([
      ['SYNTHETIC', '2019-12-26', '2020-01-02'],
      ['ACTUAL_ETF', '2020-01-03', '2020-01-09'],
    ])
    expect(allActual(zones)).toBe(false)
  })

  it('drops the zone once the line that needed it is no longer drawn', () => {
    expect(allActual(zonesForRuns([run('REAL')], of))).toBe(true)
  })

  it('has no zones with nothing drawn', () => {
    expect(zonesForRuns([], of)).toEqual([])
  })

  it('summarises what is not real, and says nothing when all of it is', () => {
    const summary = replacedSummary(zonesForRuns([run('REAL', 'MADE')], of), (id) => `name-${id}`)
    expect(summary?.start).toBe('2019-12-26')
    expect(summary?.end).toBe('2020-01-02')
    expect(summary?.items).toEqual(['name-MADE 합성'])
    expect([...summary!.years]).toEqual(['2019', '2020'])
    expect(replacedSummary(zonesForRuns([run('REAL')], of), (id) => id)).toBeNull()
  })
})

const theme = { neutral: '#888', axisLine: '#ccc', textMuted: '#666', font: 'sans-serif' } as unknown as ChartTheme

describe('computeDataZones', () => {
  const segments: Record<string, Segment[]> = {
    A: [seg('2019-12-26', '2020-01-03', 'SYNTHETIC'), seg('2020-01-06', '2020-01-09', 'ACTUAL_ETF')],
    B: [seg('2019-12-26', '2019-12-31', 'PROXY_ASSET'), seg('2020-01-02', '2020-01-09', 'ACTUAL_ETF')],
  }
  const zones = computeDataZones(dates, ['A', 'B'], (id) => segments[id])

  it('splits where the worst level changes and stretches the first zone back to the purchase day', () => {
    expect(zones.map((z) => [z.level, z.start, z.end])).toEqual([
      ['SYNTHETIC', '2019-12-26', '2020-01-03'],
      ['ACTUAL_ETF', '2020-01-06', '2020-01-09'],
    ])
    expect(zones[0]!.startIndex).toBe(0)
    expect(zones[1]!.startIndex).toBe(6)
  })

  it('keeps each asset\'s levels in date order, so a mid-zone change shows as a path', () => {
    expect(zones[0]!.assets).toEqual([
      { assetId: 'A', levels: ['SYNTHETIC'] },
      { assetId: 'B', levels: ['PROXY_ASSET', 'ACTUAL_ETF'] },
    ])
  })

  it('does not classify the purchase day, which earns no return', () => {
    const only = computeDataZones(dates, ['A'], () => [seg('2019-12-26', '2019-12-26', 'SYNTHETIC'), seg('2019-12-27', '2020-01-09', 'ACTUAL_ETF')])
    expect(only).toHaveLength(1)
    expect(only[0]!.level).toBe('ACTUAL_ETF')
    expect(only[0]!.start).toBe(dates[0])
    expect(allActual(only)).toBe(true)
  })

  it('returns no zones without assets, dates or segments', () => {
    expect(computeDataZones([], ['A'], () => [])).toEqual([])
    expect(computeDataZones(dates, [], () => [])).toEqual([])
    expect(computeDataZones(dates, ['A'], () => undefined)).toEqual([])
    expect(allActual([])).toBe(false)
  })

  it('merges adjacent same-level spans from segments split for a note, not a level', () => {
    const split = computeDataZones(dates, ['A'], () => [seg('2019-12-26', '2019-12-31', 'PROXY_ASSET'), seg('2020-01-02', '2020-01-09', 'PROXY_ASSET')])
    expect(split).toHaveLength(1)
    expect(split[0]!.assets[0]!.levels).toEqual(['PROXY_ASSET'])
  })
})

describe('zoneAt and zoneRows', () => {
  const zones = computeDataZones(dates, ['A'], () => [seg('2019-12-26', '2020-01-03', 'PROXY_ASSET'), seg('2020-01-06', '2020-01-09', 'ACTUAL_ETF')])

  it('finds the zone a date belongs to', () => {
    expect(zoneAt(zones, '2019-12-30')!.level).toBe('PROXY_ASSET')
    expect(zoneAt(zones, '2020-01-03')!.level).toBe('PROXY_ASSET')
    expect(zoneAt(zones, '2020-01-07')!.level).toBe('ACTUAL_ETF')
    expect(zoneAt(zones, '2019-01-01')).toBeNull()
    expect(zoneAt([], '2020-01-01')).toBeNull()
  })

  it('lists only the assets that are not a real product return', () => {
    const rows = zoneRows(zones, (id) => `T-${id}`)
    expect(rows[0]!.details).toEqual(['T-A 대체'])
    expect(rows[1]!.details).toEqual([])
    expect(rows[1]!.label).toBe('실측')
  })
})

describe('zoneMarks', () => {
  const zones = computeDataZones(dates, ['A'], () => [seg('2019-12-26', '2020-01-03', 'SYNTHETIC'), seg('2020-01-06', '2020-01-09', 'ACTUAL_ETF')])

  it('runs each area to the next zone start and draws one boundary line between zones', () => {
    const { markArea, markLine } = zoneMarks(zones, dates.length, theme, { labels: true, labelPosition: 'insideTop' })
    const areas = markArea.data as unknown as { xAxis: number; label: { show: boolean; formatter: string } }[][]
    expect(areas).toHaveLength(2)
    expect(areas[0]![1]!.xAxis).toBe(areas[1]![0]!.xAxis)
    expect(areas[0]![0]!.label.formatter).toBe('합성 포함')
    expect((markLine.data as unknown[]).length).toBe(1)
  })

  it('drops labels on a phone and for zones that are too narrow', () => {
    const phone = zoneMarks(zones, dates.length, theme, { labels: false, labelPosition: 'insideTop' })
    const phoneAreas = phone.markArea.data as unknown as { label: { show: boolean } }[][]
    expect(phoneAreas).toHaveLength(2)
    expect(phoneAreas.every((pair) => !pair[0]!.label.show)).toBe(true)
    const wide = zoneMarks(zones, 1000, theme, { labels: true, labelPosition: 'insideTop' })
    const wideAreas = wide.markArea.data as unknown as { label: { show: boolean } }[][]
    expect(wideAreas).toHaveLength(2)
    expect(wideAreas.every((pair) => !pair[0]!.label.show)).toBe(true)
  })
})

describe('uniqueNames', () => {
  it('numbers repeats so the legend can tell them apart and avoids existing numbered names', () => {
    expect(uniqueNames(['a', 'b', 'a', 'a'])).toEqual(['a', 'b', 'a (2)', 'a (3)'])
    expect(uniqueNames(['A', 'A', 'A (2)'])).toEqual(['A', 'A (3)', 'A (2)'])
    expect(uniqueNames(['A (2)', 'A', 'A'])).toEqual(['A (2)', 'A', 'A (3)'])
  })
})

describe('axis choices', () => {
  it('reads the ratio over every series and ignores non-positive values', () => {
    expect(valueRatio([[10, 20, 40], [5, 80]])).toBe(16)
    expect(valueRatio([[0, -1]])).toBe(0)
    expect(valueRatio([])).toBe(0)
  })

  it('prefers log from a fourfold move', () => {
    expect(prefersLog([[100, 399]])).toBe(false)
    expect(prefersLog([[100, 400]])).toBe(true)
  })

  it('fits a log axis to a 1-2-5 grid just outside the data', () => {
    expect(logAxisBounds([[1_000, 3_300]])).toEqual({ min: 1_000, max: 5_000, ticks: [1_000, 2_000, 5_000] })
    expect(logAxisBounds([[1_300, 4_900]])!.min).toBe(1_000)
    expect(logAxisBounds([[1_300, 4_900]])!.max).toBe(5_000)
    expect(logAxisBounds([[1_000, 1_000]])).toEqual({ min: 1_000, max: 2_000, ticks: [1_000, 2_000] })
    expect(logAxisBounds([[1, 2]], 1_000)!.min).toBe(1_000)
  })

  it('keeps only powers of ten on a wide log range, and gives nothing without positive values', () => {
    expect(logAxisBounds([[10, 5_000_000]])!.ticks).toEqual([10, 100, 1_000, 10_000, 100_000, 1_000_000])
    expect(logAxisBounds([[0, -1]])).toBeNull()
    expect(logAxisBounds([])).toBeNull()
  })

  it('puts the drawdown floor past the deepest value on a 5-point step', () => {
    expect(drawdownFloor([[0, -0.5, -0.2]])).toBeCloseTo(-0.6)
    // Past −40% the axis labels every ten points, so it ends on ten: not at −45%, a label's height under −40% (#189).
    expect(drawdownFloor([[0, -0.3605], [0, -0.3206]])).toBeCloseTo(-0.5)
    // Where the large text needs more room under the trough, a third of the axis is left there, and never past −100%.
    for (const low of [-0.01, -0.2, -0.32, -0.36, -0.52, -0.66]) {
      const floor = drawdownFloor([[0, low]], 1.5)
      expect(floor, `${low}`).toBeLessThanOrEqual(low * 1.5 + 1e-9)
      expect(floor / drawdownStep(floor), `${low}`).toBeCloseTo(Math.round(floor / drawdownStep(floor)))
    }
    expect(drawdownFloor([[0, -0.95]], 1.5)).toBeCloseTo(-1)
    for (const low of [-0.01, -0.13, -0.2, -0.29, -0.36, -0.52, -0.6, -0.77]) {
      const floor = drawdownFloor([[0, low]])
      expect(floor / drawdownStep(floor), `${low}`).toBeCloseTo(Math.round(floor / drawdownStep(floor)))
      expect(floor, `${low}`).toBeLessThanOrEqual(low * 1.12)
    }
    expect(drawdownFloor([[0, -0.01]])).toBeCloseTo(-0.05)
    expect(drawdownFloor([[0, 0]])).toBeCloseTo(-0.05)
    expect(drawdownFloor([[0, -0.2], [0, -0.77]])).toBeLessThan(-0.77)
  })
})

describe('period shortcuts', () => {
  const [early, gfc, covid, rates] = PERIOD_SHORTCUTS

  it('clips a window to the data', () => {
    expect(resolveShortcut(early!, '2000-01-03', '2026-11-03')).toEqual({ from: '2000-01-03', to: '2002-12-31' })
    expect(resolveShortcut(rates!, '2000-01-03', '2026-11-03')).toEqual({ from: '2022-01-01', to: '2022-12-31' })
  })

  it('hides a window the data mostly misses', () => {
    expect(resolveShortcut(early!, '2015-01-02', '2026-11-03')).toBeNull()
    expect(resolveShortcut(gfc!, '2008-07-01', '2026-11-03')).toBeNull()
    expect(resolveShortcut(covid!, '2000-01-03', '2020-06-30')).toBeNull()
    expect(resolveShortcut(rates!, '2022-03-01', '2022-03-01')).toBeNull()
  })
})

describe('parseZoomEvent', () => {
  it('reads flat and batched events, preferring dates over percentages', () => {
    expect(parseZoomEvent({ start: 10, end: 60 })).toEqual({ start: 10, end: 60 })
    expect(parseZoomEvent({ batch: [{ start: 1, end: 2, startValue: 100, endValue: 200 }] })).toEqual({ startValue: 100, endValue: 200 })
    expect(parseZoomEvent({ batch: [{ start: 5, end: 95 }] })).toEqual({ start: 5, end: 95 })
    expect(parseZoomEvent(null)).toBeNull()
    expect(parseZoomEvent({ type: 'datazoom' })).toBeNull()
  })
})

describe('retaining a market zoom across file generations', () => {
  it('keeps the dates selected by a slider drag as observations are added', () => {
    const original = ['2025-01-01', '2025-01-03', '2025-01-07', '2025-01-09']
    const expanded = [...original, '2025-01-17']
    expect(retainZoomRange(original, expanded, { start: 25, end: 75 })).toEqual({
      startValue: Date.parse('2025-01-03'),
      endValue: Date.parse('2025-01-07'),
    })
  })

  it('clips a zoom to dates still available after a correction', () => {
    const original = ['2025-01-01', '2025-01-03', '2025-01-07', '2025-01-09']
    const corrected = original.slice(0, -1)
    expect(retainZoomRange(original, corrected, { startValue: Date.parse('2025-01-03'), endValue: Date.parse('2025-01-09') })).toEqual({
      startValue: Date.parse('2025-01-03'),
      endValue: Date.parse('2025-01-07'),
    })
  })
})

describe('rangeToIndices', () => {
  it('is the whole range without a zoom', () => {
    expect(rangeToIndices(dates, null)).toEqual({ from: 0, to: 9 })
    expect(rangeToIndices([], null)).toEqual({ from: 0, to: 0 })
  })

  it('maps dates and percentages to the days they cover', () => {
    const ms = (d: string): number => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
    expect(rangeToIndices(dates, { startValue: ms('2019-12-31'), endValue: ms('2020-01-03') })).toEqual({ from: 3, to: 5 })
    expect(rangeToIndices(dates, { startValue: ms('2019-12-28'), endValue: ms('2020-01-05') })).toEqual({ from: 2, to: 5 })
    expect(rangeToIndices(dates, { start: 0, end: 100 })).toEqual({ from: 0, to: 9 })
    expect(rangeToIndices(dates, { startValue: ms('2018-01-01'), endValue: ms('2030-01-01') })).toEqual({ from: 0, to: 9 })
  })
})

describe('chartIndices', () => {
  const length = 10_000
  const wave = Float64Array.from({ length }, (_, i) => Math.sin(i / 37))

  it('uses one budget over the whole range', () => {
    const out = chartIndices(length, [wave], { from: 0, to: length - 1 })
    expect(out.length).toBeLessThanOrEqual(2000)
    expect(out[0]).toBe(0)
    expect(out[out.length - 1]).toBe(length - 1)
  })

  it('adds near-daily points inside a zoom and keeps a coarse line everywhere else', () => {
    const view = { from: 4000, to: 4399 }
    const out = chartIndices(length, [wave], view)
    expect(out).toEqual([...out].sort((a, b) => a - b))
    expect(new Set(out).size).toBe(out.length)
    const inside = out.filter((i) => i >= view.from && i <= view.to)
    expect(inside.length).toBe(400)
    expect(out.some((i) => i < 3000)).toBe(true)
    expect(out.some((i) => i > 5500)).toBe(true)
    expect(out[0]).toBe(0)
  })

  it('keeps required indices in a zoom', () => {
    expect(chartIndices(length, [wave], { from: 100, to: 300 }, [9_001])).toContain(9_001)
  })
})

describe('table sampling', () => {
  it('takes the first day and the last trading day of each year', () => {
    expect(yearEndIndices(dates)).toEqual([0, 3, 9])
    expect(yearEndIndices(['2020-01-02'])).toEqual([0])
    expect(yearEndIndices([])).toEqual([])
  })

  it('does not repeat a first day that is also a year end', () => {
    expect(yearEndIndices(['2019-12-31', '2020-01-02', '2020-01-03'])).toEqual([0, 2])
  })

  it('finds the lowest value of each calendar year', () => {
    const values = [0, -0.1, -0.05, -0.02, -0.03, -0.2, -0.1, 0, 0, 0]
    const out = yearlyMinimum(dates, values)
    expect(out.get('2019')).toBe(-0.1)
    expect(out.get('2020')).toBe(-0.2)
  })

  it('finds an exact date or reports -1', () => {
    expect(indexOfDate(dates, '2020-01-02')).toBe(4)
    expect(indexOfDate(dates, '2020-01-04')).toBe(-1)
  })
})

describe('isZoomed', () => {
  const ms = (d: string): number => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))

  it('is false with no zoom or without dates', () => {
    expect(isZoomed(dates, null)).toBe(false)
    expect(isZoomed([], { start: 10, end: 20 })).toBe(false)
  })

  it('is false while the window still covers the whole extent', () => {
    expect(isZoomed(dates, { start: 0, end: 100 })).toBe(false)
    expect(isZoomed(dates, { startValue: ms('2019-12-26'), endValue: ms('2020-01-09') })).toBe(false)
    expect(isZoomed(dates, { startValue: ms('2018-01-01'), endValue: ms('2030-01-01') })).toBe(false)
  })

  it('is true once either edge is pulled in', () => {
    expect(isZoomed(dates, { start: 10, end: 100 })).toBe(true)
    expect(isZoomed(dates, { start: 0, end: 60 })).toBe(true)
    expect(isZoomed(dates, { startValue: ms('2019-12-31'), endValue: ms('2020-01-03') })).toBe(true)
    expect(isZoomed(dates, { startValue: ms('2019-12-26'), endValue: ms('2020-01-06') })).toBe(true)
  })
})
