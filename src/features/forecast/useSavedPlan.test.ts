import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewayError } from '../../api/gateway'
import { createMemoryGateway } from '../../api/memoryGateway'
import { getForecastClient } from '../../engine-client'
import { EngineClient } from '../../engine-client/client'
import { createSearchWorkers } from '../../engine-client/search'
import { fakeHost, type FakeHost } from '../../engine-client/testing'
import type { LifePlan, Scenario } from '../../engine/forecastTypes'
import { makeDataset } from '../../test-support/fixtures'
import { examples } from '../../test-support/gatewayExamples'
import { DEBOUNCE_MS } from './computed'
import { ForecastSession } from './forecastSession'
import { documentText } from './planDocument'
import { FULL_FORM } from './planSample.testkit'
import { createPlanStore, type PlanGateway } from './useSavedPlan'

const NOW = () => new Date('2026-12-15T03:00:00Z')

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

const settle = () => vi.advanceTimersByTimeAsync(0)
const memory = () => createMemoryGateway(examples)

describe('the plan store', () => {
  it('saves through the gateway and another device reads the same plan', async () => {
    const gateway = memory()
    const first = createPlanStore(gateway, NOW)
    first.send({ type: 'check' })
    await settle()
    first.send({ type: 'replace', form: FULL_FORM, paths: [] })
    first.send({ type: 'save' })
    await settle()
    expect(first.getState().base?.version).toBeGreaterThan(0)

    const second = createPlanStore(gateway, NOW)
    second.send({ type: 'check' })
    await settle()
    expect(documentText(second.getState().form, '2026-12')).toBe(documentText(FULL_FORM, '2026-12'))
  })

  it('gives up on an answer that does not come and reads again', async () => {
    const real = memory()
    let aborted = false
    const gateway: PlanGateway = {
      getLifePlan: (signal) => real.getLifePlan(signal),
      deleteLifePlan: (base, signal) => real.deleteLifePlan(base, signal),
      putLifePlan: (_base, _plan, signal) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            aborted = true
            reject(new GatewayError(0, 'aborted'))
          })
        }),
    }
    const store = createPlanStore(gateway, NOW, 1000)
    store.send({ type: 'check' })
    await settle()
    store.send({ type: 'replace', form: FULL_FORM, paths: [] })
    store.send({ type: 'save' })
    await vi.advanceTimersByTimeAsync(999)
    expect(store.getState().op?.kind).toBe('save')
    await vi.advanceTimersByTimeAsync(1)
    await settle()
    expect(aborted).toBe(true)
    // the read after the silent save answered: nothing is there, and the unanswered write is still remembered
    expect(store.getState().op).toBeNull()
    expect(store.getState().pending).toHaveLength(1)
    expect(store.getState().form.currentAge).toBe(FULL_FORM.currentAge)
  })

  it('ends the workers and tells the screen as a logout takes the plan off, before anyone draws without it', async () => {
    const order: string[] = []
    const ended = vi.spyOn(getForecastClient(), 'forget').mockImplementation(() => void order.push('forget'))
    const store = createPlanStore(memory(), NOW, undefined, undefined, (wipes) => order.push(`wipe ${wipes}`))
    store.subscribe(() => order.push(`draw ${store.getState().wipes}`))
    store.send({ type: 'check' })
    await settle()
    // a logout wipes only what the gateway holds
    store.send({ type: 'replace', form: FULL_FORM, paths: [] })
    store.send({ type: 'save' })
    await settle()
    expect(ended).not.toHaveBeenCalled()
    order.length = 0
    store.send({ type: 'ended' })
    expect(ended).toHaveBeenCalledTimes(1)
    // the workers first: what the screen then takes back finds nothing running, and arms no timer
    expect(order).toEqual(['forget', 'wipe 1', 'draw 1'])
    ended.mockRestore()
  })

  it('has the engines forget the plan when a logout takes it off the screen, and not before', async () => {
    const real = memory()
    let loggedOut = false
    const gateway: PlanGateway = {
      getLifePlan: (signal) => (loggedOut ? Promise.reject(new GatewayError(401, 'SESSION_REQUIRED')) : real.getLifePlan(signal)),
      putLifePlan: (base, plan, signal) => real.putLifePlan(base, plan, signal),
      deleteLifePlan: (base, signal) => real.deleteLifePlan(base, signal),
    }
    const forget = vi.fn()
    const store = createPlanStore(gateway, NOW, 1000, forget)
    store.send({ type: 'check' })
    await settle()
    store.send({ type: 'replace', form: FULL_FORM, paths: [] })
    store.send({ type: 'save' })
    await settle()
    expect(forget).not.toHaveBeenCalled()
    loggedOut = true
    store.send({ type: 'check' })
    await settle()
    expect(store.getState().wipes).toBe(1)
    expect(forget).toHaveBeenCalledTimes(1)
  })

  it('tells its subscribers, and only of changes', async () => {
    const store = createPlanStore(memory(), NOW)
    const listener = vi.fn()
    const stop = store.subscribe(listener)
    store.send({ type: 'month', month: '2026-12' })
    expect(listener).not.toHaveBeenCalled()
    store.send({ type: 'check' })
    await settle()
    expect(listener).toHaveBeenCalled()
    stop()
    listener.mockClear()
    store.send({ type: 'check' })
    expect(listener).not.toHaveBeenCalled()
  })
})

/**
 * The store, the session and the engine clients as a screen wires them, with stand-ins for the workers only: what a log
 * out leaves behind is decided by the order in which the store ends them and tells the session.
 */
async function forecasting(cores: number) {
  const figuresHost = fakeHost()
  const searchHost = fakeHost()
  const client = new EngineClient({ transport: figuresHost.factory })
  const workers = createSearchWorkers(
    () => cores,
    () => new EngineClient({ transport: searchHost.factory }),
  )
  const session = new ForecastSession({ forecast: (...request) => client.forecast(...request), search: workers.search, searchWorker: workers.forecasts })
  const store = createPlanStore(
    memory(),
    NOW,
    undefined,
    () => {
      client.forget()
      workers.forget()
    },
    session.wipe,
  )
  store.send({ type: 'check' })
  await settle()
  // a logout wipes only what the gateway holds
  store.send({ type: 'replace', form: FULL_FORM, paths: [] })
  store.send({ type: 'save' })
  await settle()
  const dataset = makeDataset({ dates: ['2020-01-31'], assets: { A: [null] } })
  const submit = (name: string, ...ids: string[]) =>
    session.submit({
      dataset,
      planState: { status: 'ready', plan: { name } as unknown as LifePlan, scenarios: ids.map((id) => ({ id, name: id, changes: {} }) as Scenario), invalid: {}, blank: {} },
      wipes: 0,
    })
  submit('secret', 's1')
  return { session, store, figuresHost, searchHost, submit }
}

/** Answers the forecast a worker was last given. */
async function answerForecast(host: FakeHost, outcome: object) {
  const { posted } = host.transports[0]!
  const asked = posted.filter((message) => message.type === 'forecast').at(-1)!
  host.reply({ type: 'forecasted', id: (asked as { id: number }).id, outcome: outcome as never }, 0)
  await settle()
}

describe('a logout while a long computation runs', () => {
  const ages = { status: 'ok', base: { main: { retirement: {} }, lowered: { retirement: {} } } }

  async function loggedOut({ session, store, figuresHost, searchHost }: Awaited<ReturnType<typeof forecasting>>) {
    store.send({ type: 'ended' })
    // no timer is left holding a request, and so the plan in it
    expect(vi.getTimerCount()).toBe(0)
    const hosts = [...figuresHost.transports, ...searchHost.transports]
    expect(hosts.map((host) => host.terminated)).toEqual(hosts.map(() => true))
    const emptied = session.getSnapshot()
    expect(emptied.wipes).toBe(1)
    expect(JSON.stringify(session)).not.toContain('secret')
    for (const host of hosts) {
      for (const message of host.posted) if (message.type !== 'load' && 'id' in message) host.handlers.message({ type: 'forecasted', id: message.id, outcome: { status: 'ok', marker: 'late', scenarios: [] } as never })
    }
    await vi.advanceTimersByTimeAsync(10 * DEBOUNCE_MS)
    expect(session.getSnapshot()).toBe(emptied)
  }

  it('leaves no timer with the plan when the ages are being searched', async () => {
    const screen = await forecasting(2)
    await answerForecast(screen.figuresHost, { status: 'ok', scenarios: [] })
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(screen.searchHost.transports.map((host) => host.posted.at(-1)!.type)).toEqual(['searchShard', 'searchShard'])
    await loggedOut(screen)
  })

  /** The comparison's ages are on their way to the one search worker. */
  async function countingAges() {
    const screen = await forecasting(1)
    await answerForecast(screen.figuresHost, { status: 'ok', scenarios: [] })
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    await answerForecast(screen.figuresHost, { status: 'ok', scenarios: [] })
    await answerForecast(screen.searchHost, ages)
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    expect(screen.searchHost.transports[0]!.posted.filter((message) => message.type === 'forecast')).toHaveLength(2)
    return screen
  }

  it('leaves no timer with the plan when the comparison’s ages are being counted', async () => {
    await loggedOut(await countingAges())
  })

  it('leaves no timer with a plan whose search was taken back just before', async () => {
    const screen = await forecasting(2)
    await answerForecast(screen.figuresHost, { status: 'ok', scenarios: [] })
    await vi.advanceTimersByTimeAsync(DEBOUNCE_MS)
    screen.submit('secretChanged', 's1')
    await loggedOut(screen)
  })

  it('leaves no timer with a plan whose ages were taken back just before', async () => {
    const screen = await countingAges()
    screen.submit('secret', 's2')
    await loggedOut(screen)
  })
})
