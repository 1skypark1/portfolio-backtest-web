import { describe, expect, it } from 'vitest'
import type { RebalanceEvent, RebalanceTrigger } from '../../engine/types'
import { CASH_ID, eventKeepIndices, eventsTouchCash, latestEvents, MANY_MARKERS, markerStyle, nearestEventIndex, TICK_PCT, triggerLabel, weightColumns, yearEndIndices } from './weightsModel'

function event(dateIndex: number, cash = 0): RebalanceEvent {
  return {
    date: `d${dateIndex}`,
    dateIndex,
    trigger: 'calendar',
    decisionDate: null,
    preWeights: [0.6, 0.4 - cash],
    preCashWeight: cash,
    postWeights: [0.5, 0.5 - cash],
    postCashWeight: cash,
    trades: [0, 0],
    turnover: 0,
    cost: 0,
    tax: 0,
    preValue: 1,
    postValue: 1,
  }
}

describe('weightColumns', () => {
  const base = { dates: ['a', 'b', 'c'], assetIds: ['X', 'Y'], weights: Float64Array.from([0.5, 0.5, 0.6, 0.4, 0.7, 0.3]), cashWeight: new Float64Array(3) }

  it('de-interleaves the row-major weights into percent columns', () => {
    const cols = weightColumns(base)
    expect(cols.map((c) => c.id)).toEqual(['X', 'Y'])
    expect(Array.from(cols[0]!.values)).toEqual([50, 60, 70])
    expect(cols[1]!.values[2]).toBeCloseTo(30, 10)
  })

  it('adds a cash column only when some day holds cash', () => {
    expect(weightColumns(base).some((c) => c.id === CASH_ID)).toBe(false)
    const cols = weightColumns({ ...base, cashWeight: Float64Array.from([0, 0.1, 0]) })
    expect(cols[2]!.id).toBe(CASH_ID)
    expect(Array.from(cols[2]!.values)).toEqual([0, 10, 0])
  })

  it('returns empty columns for a result with no assets', () => {
    expect(weightColumns({ dates: [], assetIds: [], weights: new Float64Array(0), cashWeight: new Float64Array(0) })).toEqual([])
  })
})

describe('events and markers', () => {
  it('labels every trigger in Korean', () => {
    const triggers: RebalanceTrigger[] = ['calendar', 'interval', 'band', 'composite_band', 'composite_restore']
    for (const t of triggers) expect(triggerLabel(t)).toMatch(/[가-힣]/)
    expect(new Set(triggers.map(triggerLabel)).size).toBe(triggers.length)
  })

  it('lists newest first and honours the limit', () => {
    const events = [event(1), event(5), event(9)]
    expect(latestEvents(events, 2).map((e) => e.dateIndex)).toEqual([9, 5])
    expect(latestEvents(events, null).map((e) => e.dateIndex)).toEqual([9, 5, 1])
    expect(latestEvents(events, 0)).toEqual([])
    expect(events.map((e) => e.dateIndex)).toEqual([1, 5, 9])
  })

  it('shortens the markers to ticks once there are many', () => {
    const few = markerStyle(MANY_MARKERS)
    const many = markerStyle(MANY_MARKERS + 1)
    expect(few.short).toBe(false)
    expect(many.short).toBe(true)
    expect(many.width).toBeLessThanOrEqual(few.width)
    expect(TICK_PCT).toBeGreaterThan(0)
    expect(TICK_PCT).toBeLessThan(100)
  })

  it('keeps the event day and the day before, inside the range and without repeats', () => {
    expect(eventKeepIndices([event(0), event(1), event(5), event(99)], 10)).toEqual([0, 1, 4, 5])
  })

  it('detects cash in events', () => {
    expect(eventsTouchCash([event(1), event(2)])).toBe(false)
    expect(eventsTouchCash([event(1), event(2, 0.05)])).toBe(true)
  })
})

describe('yearEndIndices', () => {
  it('picks the last day of each year and the final day', () => {
    expect(yearEndIndices(['2020-12-30', '2020-12-31', '2021-01-04', '2021-06-01'])).toEqual([1, 3])
    expect(yearEndIndices(['2020-12-31'])).toEqual([0])
    expect(yearEndIndices([])).toEqual([])
  })
})

describe('nearestEventIndex', () => {
  const ms = [100, 200, 300]
  it('finds the closest event inside the tolerance', () => {
    expect(nearestEventIndex(ms, 205, 10)).toBe(1)
    expect(nearestEventIndex(ms, 195, 10)).toBe(1)
    expect(nearestEventIndex(ms, 100, 0)).toBe(0)
    expect(nearestEventIndex(ms, 290, 15)).toBe(2)
  })
  it('returns -1 outside the tolerance, before and after the list, and for no events', () => {
    expect(nearestEventIndex(ms, 250, 10)).toBe(-1)
    expect(nearestEventIndex(ms, 0, 10)).toBe(-1)
    expect(nearestEventIndex(ms, 999, 10)).toBe(-1)
    expect(nearestEventIndex([], 5, 10)).toBe(-1)
  })
  it('breaks a tie towards the closer of two neighbours, and the earlier on an exact tie', () => {
    expect(nearestEventIndex(ms, 160, 100)).toBe(1)
    expect(nearestEventIndex(ms, 140, 100)).toBe(0)
    expect(nearestEventIndex(ms, 150, 100)).toBe(0)
  })
})
