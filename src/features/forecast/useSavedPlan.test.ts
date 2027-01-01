import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewayError } from '../../api/gateway'
import { createMemoryGateway } from '../../api/memoryGateway'
import { examples } from '../../test-support/gatewayExamples'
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
    expect(forget).toHaveBeenCalledWith(store.getState().wipes)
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
