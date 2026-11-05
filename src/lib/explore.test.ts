// Exploration and walk-forward on a small deterministic dataset, through the real wasm engine.

import { describe, expect, it } from 'vitest'
import type { BacktestOptions, Dataset, Portfolio } from '../engine/types'
import { compareBacktests } from '../test-support/engine'
import { makeDataset, options as baseOptions } from '../test-support/fixtures'
import { buildCandidates, candidateCount, Cancelled, compositions, explore, objectiveValue, planFolds, rankShift, ranks, walkForward, CHUNK, type Compare } from './explore'

// Weekdays from 2010-01-04 through 2017-12-29. A grows steadily; B swings harder and, before 2013, is a stand-in.
function weekdays(): string[] {
  const out: string[] = []
  for (let ms = Date.parse('2010-01-04T00:00:00Z'); ms <= Date.parse('2017-12-29T00:00:00Z'); ms += 86_400_000) {
    const d = new Date(ms).getUTCDay()
    if (d !== 0 && d !== 6) out.push(new Date(ms).toISOString().slice(0, 10))
  }
  return out
}
const dates = weekdays()
const returnsA = dates.map((_, i) => (i === 0 ? null : 0.0003 + 0.002 * Math.sin(i / 7)))
const returnsB = dates.map((_, i) => (i === 0 ? null : 0.0005 + 0.01 * Math.sin(i / 11)))
const dataset: Dataset = makeDataset({
  dates,
  assets: {
    A: { returns: returnsA },
    B: {
      returns: returnsB,
      actualFrom: '2013-01-01',
      segments: [
        { start: '2010-01-04', end: '2012-12-31', level: 'SYNTHETIC', sourceId: 'test:syn', sourceLabel: 'syn' },
        { start: '2013-01-01', end: '2017-12-29', level: 'ACTUAL_ETF', sourceId: 'test:B', sourceLabel: 'B' },
      ],
    },
    C: returnsA.map((r) => (r === null ? null : r / 2)),
  },
})

const options: BacktestOptions = baseOptions({ start: '2010-01-04', end: '2017-12-29' })

const compare: Compare = async (jobs) => jobs.map((j) => compareBacktests(dataset, j.portfolios, j.options))

describe('candidates', () => {
  it('splits the varied pool in steps and keeps the rest fixed', () => {
    expect(compositions(100, 2, 50)).toEqual([[0, 100], [50, 50], [100, 0]])
    const built = buildCandidates({ A: 40, B: 20, C: 40 }, ['A', 'B'], 20)
    if (!('candidates' in built)) throw new Error('expected candidates')
    // pool 60 in steps of 20 -> 4 splits; C stays 40.
    expect(built.candidates.map((c) => c.varied)).toEqual([{ A: 0, B: 60 }, { A: 20, B: 40 }, { A: 40, B: 20 }, { A: 60, B: 0 }])
    for (const c of built.candidates) expect(Object.values(c.weights).reduce((a, b) => a + b, 0)).toBe(100)
    expect(built.candidates[0]!.weights).toEqual({ C: 40, B: 60 })
  })

  it('counts compositions with the closed form', () => {
    for (const [pool, parts, step] of [[100, 3, 10], [60, 4, 20], [100, 2, 5]] as const) expect(candidateCount(pool, parts, step)).toBe(compositions(pool, parts, step).length)
  })

  it('refuses grids that are empty, off the step, or too big', () => {
    expect(buildCandidates({ A: 50, B: 50 }, ['A'], 10)).toEqual({ problem: 'too_few' })
    expect(buildCandidates({ A: 50, B: 50 }, ['A', 'B'], 30)).toEqual({ problem: 'bad_step' })
    expect(buildCandidates({ A: 0, B: 0, C: 100 }, ['A', 'B'], 10)).toEqual({ problem: 'no_pool' })
    expect(buildCandidates({ A: 25, B: 25, C: 25, D: 25 }, ['A', 'B', 'C', 'D'], 1)).toEqual({ problem: 'too_many_candidates' })
  })
})

describe('ranks', () => {
  it('ranks the highest first, ties share, missing has none', () => {
    expect(ranks([1, 3, 3, null, 2])).toEqual([4, 1, 1, null, 3])
  })
})

describe('folds', () => {
  it('chains test windows after each training window', () => {
    expect(planFolds('2010-01-04', '2017-12-29', 3, 1).map((f) => [f.trainStart, f.testStart, f.testEnd])).toEqual([
      ['2010-01-04', '2013-01-04', '2014-01-04'],
      ['2011-01-04', '2014-01-04', '2015-01-04'],
      ['2012-01-04', '2015-01-04', '2016-01-04'],
      ['2013-01-04', '2016-01-04', '2017-01-04'],
    ])
    expect(planFolds('2010-01-04', '2012-06-01', 3, 1)).toEqual([])
  })
})

describe('explore', () => {
  const grid = buildCandidates({ A: 50, B: 50 }, ['A', 'B'], 25)
  if (!('candidates' in grid)) throw new Error('grid')

  it('runs every candidate over four windows and reports ranks without picking a winner', async () => {
    const result = await explore(compare, { candidates: grid.candidates, options, objective: 'cagr', holdoutYears: 2 }, () => false, () => undefined)
    expect(result.rows).toHaveLength(5)
    expect(result.jobs).toBe(20)
    expect(result.splitDate).toBe('2015-12-29')
    // Each cell is the single-portfolio engine answer for that window.
    const row = result.rows[2]!
    const direct = (o: BacktestOptions): number => objectiveValue(compareBacktests(dataset, [{ id: 'x', name: 'x', weights: row.candidate.weights }], o).results[0]!, 'cagr')!
    expect(row.full).toBe(direct(options))
    expect(row.train).toBe(direct({ ...options, end: '2015-12-29' }))
    expect(row.test).toBe(direct({ ...options, start: '2015-12-29' }))
    expect(row.actual).toBe(direct({ ...options, dataMode: 'actualOnly' }))
    // actualOnly starts where B's real history does, so a B-heavy candidate has fewer years and may rank differently.
    expect(result.actualStart).toBe('2013-01-01')
    expect(rankShift(row)).toBe(row.actualRank! - row.fullRank!)
    // Real share: 100% A is fully real, a B-heavy mix is not.
    const allA = result.rows.find((r) => r.candidate.varied.A === 100)!
    expect(allA.actualShare).toBeCloseTo(1, 9)
    const allB = result.rows.find((r) => r.candidate.varied.B === 100)!
    expect(allB.actualShare!).toBeLessThan(1)
  })

  it('turns an engine refusal into an empty cell, not a failed exploration', async () => {
    const refusing: Compare = async (jobs) => jobs.map((j) => compareBacktests(dataset, j.portfolios, { ...j.options, end: j.options.start < '2011-01-01' ? '2009-01-01' : j.options.end }))
    const result = await explore(refusing, { candidates: grid.candidates, options, objective: 'sharpe', holdoutYears: 2 }, () => false, () => undefined)
    expect(result.rows.every((r) => r.full === null)).toBe(true)
    expect(result.rows.every((r) => r.fullRank === null)).toBe(true)
  })

  it('stops between chunks when cancelled and reports progress', async () => {
    const big = buildCandidates({ A: 50, B: 50 }, ['A', 'B'], 5)
    if (!('candidates' in big)) throw new Error('grid')
    let calls = 0
    const seen: number[] = []
    await expect(
      explore(
        async (jobs) => {
          calls++
          return compare(jobs)
        },
        { candidates: big.candidates, options, objective: 'cagr', holdoutYears: 2 },
        () => calls >= 1,
        (p) => seen.push(p.done),
      ),
    ).rejects.toBeInstanceOf(Cancelled)
    expect(calls).toBe(1)
    // The answer that arrives after the cancel is dropped, so nothing was counted.
    expect(seen).toEqual([])
    expect(CHUNK).toBeGreaterThan(0)
  })

  it('treats a superseded answer (null) as cancelled', async () => {
    await expect(explore(async () => null, { candidates: grid.candidates, options, objective: 'cagr', holdoutYears: 2 }, () => false, () => undefined)).rejects.toBeInstanceOf(Cancelled)
  })
})

describe('walk-forward', () => {
  const grid = buildCandidates({ A: 50, B: 50 }, ['A', 'B'], 25)
  if (!('candidates' in grid)) throw new Error('grid')
  const baseline: Portfolio = { id: 'base', name: 'base', weights: { A: 50, B: 50 } }

  it('picks on the training window only and scores the pick on the test window', async () => {
    const result = await walkForward(compare, { candidates: grid.candidates, baseline, options, objective: 'cagr', trainYears: 3, testYears: 1 }, () => false, () => undefined)
    expect(result.folds).toHaveLength(4)
    expect(result.jobs).toBe(4 * (5 + 2))
    for (const f of result.folds) {
      // The pick is the argmax of the training objective, recomputed here.
      const train = grid.candidates.map((c) => objectiveValue(compareBacktests(dataset, [{ id: 'x', name: 'x', weights: c.weights }], { ...options, start: f.fold.trainStart, end: f.fold.trainEnd }).results[0] ?? null, 'cagr'))
      const best = Math.max(...(train.filter((v) => v !== null) as number[]))
      expect(f.trainValue).toBe(best)
      expect(f.chosen!.weights).toEqual(grid.candidates[train.indexOf(best)]!.weights)
      // The test growth is the engine's twrEnd for the test window.
      const run = compareBacktests(dataset, [{ id: 'x', name: 'x', weights: f.chosen!.weights }], { ...options, start: f.fold.testStart, end: f.fold.testEnd }).results[0]!
      expect(f.chosenGrowth).toBe(run.metrics.twrEnd)
    }
    const chained = result.folds.reduce((p, f) => p * f.chosenGrowth!, 1)
    expect(result.chosenChained).toBeCloseTo(chained, 12)
    expect(result.compared).toBe(4)
    expect(result.distinctPicks).toBeGreaterThanOrEqual(1)
  })

  it('gives no folds, and no chained numbers, for a range shorter than one train plus test', async () => {
    const short = { ...options, end: '2011-06-01' }
    const result = await walkForward(compare, { candidates: grid.candidates, baseline, options: short, objective: 'cagr', trainYears: 3, testYears: 1 }, () => false, () => undefined)
    expect(result.folds).toEqual([])
    expect(result.chosenChained).toBeNull()
    expect(result.compared).toBe(0)
  })
})
