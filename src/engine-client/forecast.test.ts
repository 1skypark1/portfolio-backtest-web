import { describe, expect, it } from 'vitest'
import { makeDataset } from '../test-support/fixtures'
import type { LifePlan } from '../engine/forecastTypes'
import { EngineClient } from './client'
import { inProcessTransport } from './inProcess'
import { fakeHost } from './testing'

const dates = ['2020-01-31', '2020-02-28', '2020-03-31', '2020-04-30']
const dataset = makeDataset({ dates, assets: { A: [null, 0.1, -0.05, 0.02] } })
const plan: LifePlan = {
  kind: 'life-plan', schemaVersion: 1, asOf: '2026-12', currentAge: 40, currentAgeMonths: 0, endAge: 42, retirementAge: 41,
  inflationPct: 2, returnAdjustPct: 0, successThresholdPct: 90, fiMultiple: 25, cash: { amountKrw: 0, annualRatePct: 0 },
  assets: [{ id: 'invest', name: '투자자산', kind: 'investment', amountKrw: 10_000_000, growth: { kind: 'portfolio', weights: { A: 100 }, rebalance: { kind: 'none' } } }],
  incomes: [], expenses: [{ id: 'living', name: '생활비', monthlyKrw: 100_000, from: 'retirement' }],
}
const options = { paths: 50, seed: 1 }

describe('the forecast through the engine boundary', () => {
  it('computes a plan and answers with a whole outcome', async () => {
    const client = new EngineClient({ transport: inProcessTransport(), mode: 'in-process' })
    const reply = await client.forecast(dataset, plan, options)
    expect(reply.status).toBe('ok')
    if (reply.status !== 'ok' || reply.outcome.status !== 'ok') throw new Error('expected a result')
    expect(reply.outcome.material).toEqual({ firstMonth: '2020-02', lastMonth: '2020-03', months: 2 })
    expect(reply.outcome.base.main.success.paths).toBe(50)
    expect(reply.outcome.base.main.rows.map((r) => r.step)).toEqual([0, 12, 24])
  })

  it('answers a plan the engine refuses with its reason and path, not an exception', async () => {
    const client = new EngineClient({ transport: inProcessTransport(), mode: 'in-process' })
    const reply = await client.forecast(dataset, { ...plan, retirementAge: 30 }, options)
    expect(reply).toMatchObject({ status: 'ok', outcome: { status: 'failure', reason: 'invalid_plan', path: 'retirementAge' } })
  })

  it('drops a forecast that a newer one replaced while the worker was busy', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    void client.forecast(dataset, plan, options)
    const replaced = client.forecast(dataset, plan, options)
    void client.forecast(dataset, plan, options)
    await expect(replaced).resolves.toEqual({ status: 'stale' })
  })

  it('can abandon a running forecast: it resolves as stale and the next one starts a fresh worker', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const running = client.forecast(dataset, plan, options)
    const behind = client.forecast(dataset, plan, options)
    client.cancel()
    await expect(running).resolves.toEqual({ status: 'stale' })
    await expect(behind).resolves.toEqual({ status: 'stale' })
    expect(host.transports[0]!.terminated).toBe(true)
    void client.forecast(dataset, plan, options)
    expect(host.transports).toHaveLength(2)
    expect(host.transports[1]!.posted.map((m) => m.type)).toEqual(['load', 'forecast'])
  })

  it('keeps an idle worker when there is nothing to abandon', async () => {
    const host = fakeHost()
    const client = new EngineClient({ transport: host.factory })
    const first = client.forecast(dataset, plan, options)
    host.reply({ type: 'forecasted', id: 1, outcome: {} as never })
    await first
    client.cancel()
    expect(host.transports[0]!.terminated).toBe(false)
  })

  it('searches the retirement ages and states when the investments cover the multiple', async () => {
    const client = new EngineClient({ transport: inProcessTransport(), mode: 'in-process' })
    const reply = await client.forecast(dataset, plan, { ...options, retirementSearch: true })
    if (reply.status !== 'ok' || reply.outcome.status !== 'ok') throw new Error('expected a result')
    const { main, lowered } = reply.outcome.base
    expect(main.retirement?.byAge.map((c) => c.age)).toEqual([40, 41])
    expect(main.retirement?.thresholdPct).toBe(90)
    expect(main.retirement?.byAge[1]!.success).toEqual(main.success)
    expect(lowered.retirement?.byAge).toHaveLength(2)
    expect(main.fi.multiple).toBe(25)
  })

  it('has its own worker, so a lab run does not wait for a running forecast', async () => {
    const forecastHost = fakeHost()
    const labHost = fakeHost()
    const forecasting = new EngineClient({ transport: forecastHost.factory })
    const lab = new EngineClient({ transport: labHost.factory })
    void forecasting.forecast(dataset, plan, options)
    const job = { portfolios: [], options: {} as never }
    const run = lab.compare(dataset, [job], 'main')
    labHost.reply({ type: 'compared', id: 1, results: [] })
    await expect(run).resolves.toMatchObject({ status: 'ok' })
    expect(forecastHost.transports[0]!.posted.map((m) => m.type)).toEqual(['load', 'forecast'])
  })
})
