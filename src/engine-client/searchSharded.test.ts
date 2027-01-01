import { describe, expect, it, vi } from 'vitest'

import type { LifePlan, SearchShardResult } from '../engine/forecastTypes'
import { makeDataset } from '../test-support/fixtures'
import { EngineClient } from './client'
import { inProcessTransport } from './inProcess'
import { searchSharded } from './search'

const dates = Array.from({ length: 36 }, (_, i) => new Date(Date.UTC(2020, i + 1, 0)).toISOString().slice(0, 10))
const dataset = makeDataset({ dates, assets: { A: dates.map((_, i) => (i === 0 ? null : [0.09, -0.08, 0.04, -0.03, 0.01][i % 5]!)) } })
const plan: LifePlan = {
  kind: 'life-plan', schemaVersion: 1, asOf: '2026-12', currentAge: 40, currentAgeMonths: 0, endAge: 52, retirementAge: 45,
  inflationPct: 2, returnAdjustPct: 0, successThresholdPct: 60, fiMultiple: 25, cash: { amountKrw: 5_000_000, annualRatePct: 1 },
  assets: [{ id: 'invest', name: '투자자산', kind: 'investment', amountKrw: 40_000_000, growth: { kind: 'portfolio', weights: { A: 100 }, rebalance: { kind: 'none' } } }],
  incomes: [{ id: 'work', name: '근로', kind: 'work', monthlyKrw: 2_000_000 }],
  expenses: [{ id: 'living', name: '생활비', monthlyKrw: 1_200_000 }],
}

const newClient = () => new EngineClient({ transport: inProcessTransport(), mode: 'in-process', timeoutMs: 0 })
const pool = [newClient(), newClient(), newClient(), newClient()]

async function single(paths: number) {
  const reply = await newClient().forecast(dataset, plan, { paths, seed: 7, retirementSearch: true })
  if (reply.status !== 'ok' || reply.outcome.status !== 'ok') throw new Error('expected a result')
  const { main, lowered } = reply.outcome.base
  return { main: main.retirement!, lowered: lowered.retirement! }
}

describe('the sharded retirement-age search', () => {
  // 101 does not divide by 2, 3 or 4; 5 over 4 workers makes three shards; 3 is fewer paths than 4 workers.
  it.each([101, 5, 3])('says what one worker says, letter for letter, over %i paths', async (paths) => {
    const want = await single(paths)
    for (const workers of [1, 2, 3, 4]) {
      const asked = pool.map((client) => vi.spyOn(client, 'searchShard'))
      const reply = await searchSharded(dataset, plan, { paths, seed: 7, retirementSearch: true }, pool.slice(0, workers))
      const shards = asked.filter((spy) => spy.mock.calls.length > 0).length
      asked.forEach((spy) => spy.mockRestore())
      expect(shards).toBe(Math.ceil(paths / Math.ceil(paths / Math.min(workers, paths))))
      if (reply.status !== 'ok') throw new Error(`expected a result with ${workers} workers`)
      expect(JSON.stringify({ main: reply.main, lowered: reply.lowered })).toBe(JSON.stringify(want))
    }
  })

  it('has both passing and failing candidates, so the comparison above means something', async () => {
    const { main } = await single(101)
    expect(main.earliestAge).not.toBeNull()
    expect(main.byAge.some((c) => c.success.successes < 101 * 0.6)).toBe(true)
  })

  it.each<[string, (shard: SearchShardResult) => SearchShardResult]>([
    ['leaves a gap', (s) => ({ ...s, pathStart: s.pathStart + 1 })],
    ['overlaps the one before', (s) => ({ ...s, pathStart: s.pathStart - 1 })],
    ['stops short of the last path', (s) => ({ ...s, pathEnd: s.pathEnd - 1 })],
    ['counts other ages', (s) => ({ ...s, ages: s.ages.map((age) => age + 1) })],
    ['counts for another number of paths', (s) => ({ ...s, paths: s.paths + 1 })],
    ['judges by another threshold', (s) => ({ ...s, thresholdPct: s.thresholdPct + 1 })],
    ['lacks a count', (s) => ({ ...s, loweredSuccesses: s.loweredSuccesses.slice(1) })],
  ])('gives no numbers when the second shard %s', async (_, spoil) => {
    const real = pool[1]!.searchShard.bind(pool[1]!)
    const spy = vi.spyOn(pool[1]!, 'searchShard').mockImplementation(async (...args) => {
      const reply = await real(...args)
      if (reply.status !== 'ok' || reply.outcome.status !== 'ok') return reply
      return { status: 'ok', outcome: spoil(reply.outcome) }
    })
    try {
      await expect(searchSharded(dataset, plan, { paths: 100, seed: 7, retirementSearch: true }, pool.slice(0, 2))).rejects.toThrow('나눠 센 탐색 결과')
    } finally {
      spy.mockRestore()
    }
  })
})
