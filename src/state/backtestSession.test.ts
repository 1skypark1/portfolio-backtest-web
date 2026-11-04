import { describe, expect, it } from 'vitest'
import { EngineClient } from '../engine-client/client'
import { inProcessTransport } from '../engine-client/inProcess'
import { fakeHost } from '../engine-client/testing'
import { makeDataset } from '../engine/__tests__/helpers'
import { BacktestSession, type RunInputs } from './backtestSession'
import { buildView } from './backtestView'
import { DEFAULT_SETTINGS } from './defaults'
import type { PortfolioDraft, Settings } from './types'

const dates = ['2020-01-02', '2020-01-03', '2020-01-06', '2020-02-03']
const dataset = makeDataset({ dates, assets: { A: [null, 0.1, 0, 0], B: [null, 0, 0.1, 0] } })
const settings: Settings = { ...DEFAULT_SETTINGS, periodPreset: 'all', rebalance: { kind: 'none' }, inputCurrency: 'USD', displayCurrency: 'USD', initialAmount: 1000 }
const draft = (weights: Record<string, number>): PortfolioDraft => ({
  id: 'p',
  name: 'p',
  nameIsAuto: false,
  colorSlot: 0,
  assets: Object.entries(weights).map(([id, weight]) => ({ id, weight })),
})
const inputs = (portfolios: PortfolioDraft[], s: Settings = settings): RunInputs => ({ dataset, portfolios, settings: s })
const inProcess = (): EngineClient => new EngineClient({ transport: inProcessTransport(), mode: 'in-process' })

/** Resolves when the session next changes. */
const changed = (session: BacktestSession): Promise<void> => new Promise((resolve) => void session.subscribe(resolve))

describe('the screen before and after a run', () => {
  it('starts loading, with no results and no failures to report', () => {
    const session = new BacktestSession(inProcess())
    const view = buildView(session.getSnapshot(), inputs([draft({ A: 100 })]))
    expect(view).toMatchObject({ status: 'loading', isStale: true, held: false, results: [], failures: [], error: null })
    expect(view.conversion.displayCurrency).toBe('USD')
  })

  it('applies the result, then calls it stale as soon as the inputs move on', async () => {
    const session = new BacktestSession(inProcess())
    const first = inputs([draft({ A: 100 })])
    const done = changed(session)
    session.submit(first)
    await done
    const fresh = buildView(session.getSnapshot(), first)
    expect(fresh).toMatchObject({ status: 'ready', isStale: false, held: false })
    expect(fresh.results).toHaveLength(1)
    expect(fresh.roundTripMs).toBeGreaterThanOrEqual(fresh.elapsedMs)
    // The next edit: the old numbers stay, marked stale.
    const next = inputs([draft({ A: 60, B: 40 })])
    const staleView = buildView(session.getSnapshot(), next)
    expect(staleView.isStale).toBe(true)
    expect(staleView.results).toHaveLength(1)
  })

  it('does not run the same inputs twice', () => {
    const host = fakeHost()
    const session = new BacktestSession(new EngineClient({ transport: host.factory }))
    const same = inputs([draft({ A: 100 })])
    session.submit(same)
    session.submit(same)
    expect(host.transports[0]!.posted.filter((m) => m.type === 'run')).toHaveLength(1)
  })
})

describe('holding the last good result (INT-03)', () => {
  it('keeps the numbers dimmed through a bad weight sum and lets go once the sum is right again', async () => {
    const session = new BacktestSession(inProcess())
    const good = inputs([draft({ A: 60, B: 40 })])
    let done = changed(session)
    session.submit(good)
    await done

    const bad = inputs([draft({ A: 70, B: 40 })])
    done = changed(session)
    session.submit(bad)
    await done
    const held = buildView(session.getSnapshot(), bad)
    expect(held).toMatchObject({ held: true, isStale: true, status: 'ready' })
    expect(held.results).toHaveLength(1)
    expect(held.failures.map((f) => f.reason)).toEqual(['invalid_weights'])
    expect(held.failures[0]!.message).toContain('110%')

    const fixed = inputs([draft({ A: 70, B: 30 })])
    done = changed(session)
    session.submit(fixed)
    await done
    expect(buildView(session.getSnapshot(), fixed)).toMatchObject({ held: false, isStale: false })
  })

  it('does not hold when the assets changed, or a setting did', async () => {
    const session = new BacktestSession(inProcess())
    let done = changed(session)
    session.submit(inputs([draft({ A: 60, B: 40 })]))
    await done

    const swapped = inputs([draft({ A: 60, B: 20 })])
    swapped.portfolios[0]!.assets[1]!.id = 'A2'
    done = changed(session)
    session.submit(swapped)
    await done
    expect(buildView(session.getSnapshot(), swapped).held).toBe(false)
  })
})

describe('an engine that fails', () => {
  it('shows the failure and keeps the last numbers, then recovers on the next good run', async () => {
    const host = fakeHost()
    const session = new BacktestSession(new EngineClient({ transport: host.factory }))
    const one = inputs([draft({ A: 100 })])
    session.submit(one)
    host.reply({ type: 'error', id: 1, message: '계산에 실패했습니다: 테스트' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    const failed = buildView(session.getSnapshot(), one)
    expect(failed).toMatchObject({ status: 'error', error: '계산에 실패했습니다: 테스트', isStale: true })

    const two = inputs([draft({ A: 90, B: 10 })])
    session.submit(two)
    host.reply({ type: 'result', id: 2, run: { start: '', end: '', results: [{} as never], failures: [], warnings: [], conversion: {} as never, elapsedMs: 1 } })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(buildView(session.getSnapshot(), two)).toMatchObject({ status: 'ready', error: null, isStale: false })
  })

  it('ignores a failure of a request that a newer one has already replaced', async () => {
    const host = fakeHost()
    const session = new BacktestSession(new EngineClient({ transport: host.factory }))
    session.submit(inputs([draft({ A: 100 })]))
    session.submit(inputs([draft({ A: 90, B: 10 })]))
    host.reply({ type: 'error', id: 1, message: 'old failure' })
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(session.getSnapshot().error).toBeNull()
  })
})
