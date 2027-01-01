// Sends the requests of the save state (planSync.ts) and hands the answers back. The plan is account data: it is kept in
// this component tree only, and nothing here writes it to the browser, the address or the console.

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react'
import { GatewayError, httpGateway, type Gateway } from '../../api/gateway'
import { onSessionEnd } from '../../api/sessionEnd'
import { forgetComputations } from './computed'
import { monthOf } from './planModel'
import { initialState, step, type Request, type SyncEvent, type SyncState } from './planSync'

/** An answer this late counts as none; the gateway writes one small file. */
export const ANSWER_TIMEOUT_MS = 20_000

export type PlanGateway = Pick<Gateway, 'getLifePlan' | 'putLifePlan' | 'deleteLifePlan'>

export interface PlanStore {
  getState(): SyncState
  subscribe(listener: () => void): () => void
  send(event: SyncEvent): void
}

/**
 * `forget` ends what still holds the plan when it is taken off the screen: it goes with the store, not with one screen.
 * `onWipe` is the screen's own part of that, and comes second: what the screen takes back then finds no request running,
 * so it starts no timer that would hold one with the plan in it. `forget` drops the timers of what was taken back before.
 */
export function createPlanStore(gateway: PlanGateway, now: () => Date = () => new Date(), timeoutMs = ANSWER_TIMEOUT_MS, forget: () => void = forgetComputations, onWipe: (wipes: number) => void = () => {}): PlanStore {
  let state = initialState(monthOf(now()))
  const listeners = new Set<() => void>()

  const apply = (event: SyncEvent): void => {
    const [next, request] = step(state, event)
    if (next !== state) {
      // before anyone is told, so that nothing asked for the old plan outlives this step
      const wiped = next.wipes !== state.wipes
      state = next
      if (wiped) {
        forget()
        onWipe(next.wipes)
      }
      listeners.forEach((listener) => listener())
    }
    if (request) void run(request)
  }

  const run = async (request: Request): Promise<void> => {
    const { id } = request
    const abort = new AbortController()
    const timer = setTimeout(() => {
      abort.abort()
      apply({ type: 'failed', id, failure: { status: 0, code: 'timeout' } })
    }, timeoutMs)
    try {
      if (request.type === 'get') {
        apply({ type: 'got', id, snapshot: await gateway.getLifePlan(abort.signal) })
      } else if (request.type === 'put') {
        const { version } = await gateway.putLifePlan(request.version, JSON.parse(request.body) as object, abort.signal)
        apply({ type: 'saved', id, version })
      } else {
        await gateway.deleteLifePlan(request.version, abort.signal)
        apply({ type: 'deleted', id })
      }
    } catch (error) {
      const failure = error instanceof GatewayError ? { status: error.status, code: error.code } : { status: 0, code: 'network' }
      apply({ type: 'failed', id, failure })
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    send(event) {
      // every action sees the month it is made in
      if (event.type !== 'month') apply({ type: 'month', month: monthOf(now()) })
      apply(event)
    },
  }
}

/**
 * The plan of the forecast screen. It reads the gateway when the screen is shown, and again when the app comes back.
 * `onWipe` is told as the plan is taken off the screen, before anything is drawn without it.
 */
export function useSavedPlan(visible: boolean, onWipe: (wipes: number) => void, gateway: PlanGateway = httpGateway): { state: SyncState; send(event: SyncEvent): void } {
  const [store] = useState(() => createPlanStore(gateway, undefined, undefined, undefined, onWipe))
  const state = useSyncExternalStore(store.subscribe, store.getState)
  const send = useCallback((event: SyncEvent) => store.send(event), [store])

  // Also while the screen is behind another tab: a log out there must not leave the plan here.
  useEffect(() => onSessionEnd(() => store.send({ type: 'ended' })), [store])

  useEffect(() => {
    if (!visible) return
    send({ type: 'check' })
    const back = () => {
      if (document.visibilityState === 'visible') send({ type: 'check' })
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [visible, send])

  return { state, send }
}
