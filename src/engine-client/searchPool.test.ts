// A logout, through the app's own search workers: a fake `Worker` stands in for the browser's.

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
  const { searchRetirementAges } = await import('./index')
  const { forgetComputations } = await import('../features/forecast/computed')
  return { started, searchRetirementAges, forgetComputations }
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

  it('starts no worker when there was no search', async () => {
    const { started, forgetComputations } = await app()
    forgetComputations()
    expect(started).toHaveLength(0)
  })
})
