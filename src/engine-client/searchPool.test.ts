// The app's own search workers: a logout, where a fake `Worker` stands in for the browser's, and a page without one.

import { afterEach, describe, expect, it, vi } from 'vitest'

import type { LifePlan } from '../engine/forecastTypes'
import { makeDataset } from '../test-support/fixtures'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

async function app() {
  const started: { terminated: boolean }[] = []
  vi.stubGlobal(
    'Worker',
    class {
      terminated = false
      constructor() {
        started.push(this)
      }
      postMessage() {}
      terminate() {
        this.terminated = true
      }
    },
  )
  vi.stubGlobal('navigator', { hardwareConcurrency: 4 })
  const { getForecastClient, searchRetirementAges, searchWorkerForecasts } = await import('./index')
  const { forgetComputations } = await import('../features/forecast/computed')
  return { started, getForecastClient, searchRetirementAges, searchWorkerForecasts, forgetComputations }
}

describe('when the plan is wiped', () => {
  it('ends every search worker that was given it, not only the first', async () => {
    const { started, searchRetirementAges, forgetComputations } = await app()
    const dataset = makeDataset({ dates: ['2020-01-31'], assets: { A: [null] } })
    const run = searchRetirementAges(dataset, { kind: 'life-plan' } as unknown as LifePlan, { paths: 100, seed: 7, retirementSearch: true })
    expect(started).toHaveLength(4)
    forgetComputations()
    expect(started.map((worker) => worker.terminated)).toEqual([true, true, true, true])
    await expect(run.reply).resolves.toEqual({ status: 'stale' })
  })

  it('ends the workers that were given the comparison’s two requests', async () => {
    const { started, getForecastClient, searchWorkerForecasts, forgetComputations } = await app()
    const dataset = makeDataset({ dates: ['2020-01-31'], assets: { A: [null] } })
    const plan = { kind: 'life-plan' } as unknown as LifePlan
    const figures = getForecastClient().forecast(dataset, plan, { paths: 100, seed: 7 }, 'scenarios')
    const ages = searchWorkerForecasts.forecast(dataset, plan, { paths: 100, seed: 7, retirementSearch: true })
    expect(started).toHaveLength(2)
    forgetComputations()
    expect(started.map((worker) => worker.terminated)).toEqual([true, true])
    await expect(figures).resolves.toEqual({ status: 'stale' })
    await expect(ages).resolves.toEqual({ status: 'stale' })
  })

  it('starts no worker when there was no search', async () => {
    const { started, forgetComputations } = await app()
    forgetComputations()
    expect(started).toHaveLength(0)
  })
})

describe('without workers', () => {
  it('asks one client for the whole search, however many cores there are', async () => {
    vi.stubGlobal('Worker', undefined)
    vi.stubGlobal('navigator', { hardwareConcurrency: 4 })
    const { EngineClient } = await import('./client')
    const forecast = vi.spyOn(EngineClient.prototype, 'forecast').mockResolvedValue({ status: 'stale' })
    const shard = vi.spyOn(EngineClient.prototype, 'searchShard').mockResolvedValue({ status: 'stale' })
    const { searchRetirementAges } = await import('./index')
    const dataset = makeDataset({ dates: ['2020-01-31'], assets: { A: [null] } })
    await searchRetirementAges(dataset, { kind: 'life-plan' } as unknown as LifePlan, { paths: 100, seed: 7, retirementSearch: true }).reply
    expect(forecast).toHaveBeenCalledOnce()
    expect(shard).not.toHaveBeenCalled()
  })
})
