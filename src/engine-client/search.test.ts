// The retirement-age search as a screen sees it: data and a plan in, one answer and a cancel out. Which worker does it,
// and how many, is the module's own business, so these tests watch what reaches the fake workers and what comes back.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { LifePlan } from '../engine/forecastTypes'
import { makeDataset } from '../test-support/fixtures'
import { ABORT_GRACE_MS, EngineClient } from './client'
import { createSearchWorkers } from './search'
import { fakeHost, type FakeHost } from './testing'
import type { ToWorker } from './types'

const dataset = makeDataset({ dates: ['2020-01-31'], assets: { A: [null] } })
const plan = { kind: 'life-plan' } as unknown as LifePlan
const options = { paths: 100, seed: 7, retirementSearch: true }

function workers(cores: number) {
  const hosts: FakeHost[] = []
  const search = createSearchWorkers(
    () => cores,
    () => {
      const host = fakeHost()
      hosts.push(host)
      return new EngineClient({ transport: host.factory, timeoutMs: 0 })
    },
  )
  return { ...search, hosts }
}

/** Every request a host has been sent, across the transports it has had. */
const requests = (host: FakeHost) => host.transports.flatMap((t) => t.posted).filter((m): m is Exclude<ToWorker, { type: 'load' }> => m.type !== 'load')

const searched = (id: number, marker: string) =>
  ({ type: 'forecasted' as const, id, outcome: { status: 'ok', base: { main: { retirement: { marker } }, lowered: { retirement: { marker: `${marker} lowered` } } } } as never })

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('on a device with one core, or without workers', () => {
  it('asks one worker for the whole search', async () => {
    const s = workers(1)
    const run = s.search(dataset, plan, options)
    expect(s.hosts).toHaveLength(1)
    expect(requests(s.hosts[0]!).map((m) => m.type)).toEqual(['forecast'])
    s.hosts[0]!.reply(searched(1, 'whole'))
    await expect(run.reply).resolves.toEqual({ status: 'ok', main: { marker: 'whole' }, lowered: { marker: 'whole lowered' } })
  })

  it('says why the engine refused', async () => {
    const s = workers(1)
    const run = s.search(dataset, plan, options)
    s.hosts[0]!.reply({ type: 'forecasted', id: 1, outcome: { status: 'failure', message: '거절' } as never })
    await expect(run.reply).resolves.toEqual({ status: 'failure', message: '거절' })
  })
})

describe('a cancelled search', () => {
  it('does not hold up the next one', async () => {
    const s = workers(1)
    const first = s.search(dataset, plan, options)
    first.cancel()
    const second = s.search(dataset, plan, options)
    await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS)
    await expect(first.reply).resolves.toEqual({ status: 'stale' })
    const { transports } = s.hosts[0]!
    expect(transports[0]!.terminated).toBe(true)
    expect(transports[1]!.posted.map((m) => m.type)).toEqual(['load', 'forecast'])
    s.hosts[0]!.reply(searched(2, 'second'))
    await expect(second.reply).resolves.toMatchObject({ status: 'ok', main: { marker: 'second' } })
  })

  it('leaves a worker that is nearly done alive, and drops its late answer', async () => {
    const s = workers(1)
    const first = s.search(dataset, plan, options)
    first.cancel()
    const second = s.search(dataset, plan, options)
    await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS - 1)
    s.hosts[0]!.reply(searched(1, 'old'))
    await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS)
    await expect(first.reply).resolves.toEqual({ status: 'stale' })
    expect(s.hosts[0]!.transports).toHaveLength(1)
    expect(s.hosts[0]!.transports[0]!.terminated).toBe(false)
    s.hosts[0]!.reply(searched(2, 'second'))
    await expect(second.reply).resolves.toMatchObject({ main: { marker: 'second' } })
  })

  it('is stale even if its answer had already arrived', async () => {
    const s = workers(1)
    const run = s.search(dataset, plan, options)
    s.hosts[0]!.reply(searched(1, 'old'))
    run.cancel()
    await expect(run.reply).resolves.toEqual({ status: 'stale' })
  })

  it('stops every worker of a split search', async () => {
    const s = workers(3)
    const run = s.search(dataset, plan, options)
    run.cancel()
    await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS)
    await expect(run.reply).resolves.toEqual({ status: 'stale' })
    expect(s.hosts.map((h) => h.transports[0]!.terminated)).toEqual([true, true, true])
  })
})

describe('a split search', () => {
  it('takes as many workers as there are cores, at most four, and gives each its own paths', () => {
    const s = workers(12)
    void s.search(dataset, plan, options)
    expect(s.hosts.flatMap(requests).map((m) => m.type === 'searchShard' && [m.pathStart, m.pathEnd])).toEqual([[0, 25], [25, 50], [50, 75], [75, 100]])
  })

  it('fails as a whole when the engine refuses one shard', async () => {
    const s = workers(2)
    const run = s.search(dataset, plan, options)
    s.hosts[0]!.reply({ type: 'searchSharded', id: 1, outcome: { status: 'ok' } as never })
    s.hosts[1]!.reply({ type: 'searchSharded', id: 1, outcome: { status: 'failure', message: '거절' } as never })
    await expect(run.reply).resolves.toEqual({ status: 'failure', message: '거절' })
  })

  it('rejects when one shard’s worker breaks', async () => {
    const s = workers(2)
    const run = s.search(dataset, plan, options)
    s.hosts[1]!.reply({ type: 'error', id: 1, message: '계산에 실패했습니다' })
    await expect(run.reply).rejects.toThrow('계산에 실패했습니다')
  })

  it('says nothing about a shard that broke after the cancel', async () => {
    const s = workers(2)
    const run = s.search(dataset, plan, options)
    run.cancel()
    s.hosts[1]!.reply({ type: 'error', id: 1, message: '계산에 실패했습니다' })
    await vi.advanceTimersByTimeAsync(ABORT_GRACE_MS)
    await expect(run.reply).resolves.toEqual({ status: 'stale' })
  })
})

describe('the comparison of scenarios', () => {
  it('goes to the first search worker, and its cancel does not make a second one', async () => {
    const s = workers(4)
    void s.forecasts.forecast(dataset, plan, options)
    s.forecasts.abortChannel('forecast')
    expect(s.hosts).toHaveLength(1)
    void s.search(dataset, plan, options)
    expect(s.hosts).toHaveLength(4)
    expect(requests(s.hosts[0]!)[0]!.type).toBe('forecast')
  })
})

describe('forgetting', () => {
  it('ends every worker that was given the plan', () => {
    const s = workers(4)
    void s.search(dataset, plan, options)
    s.forget()
    expect(s.hosts.map((h) => h.transports[0]!.terminated)).toEqual([true, true, true, true])
  })

  it('ends the comparison’s worker before any search', () => {
    const s = workers(4)
    void s.forecasts.forecast(dataset, plan, options)
    s.forget()
    expect(s.hosts.map((h) => h.transports[0]!.terminated)).toEqual([true])
  })

  it('makes no worker just to forget', () => {
    const s = workers(4)
    s.forget()
    expect(s.hosts).toHaveLength(0)
  })
})
