// The Log screen's entries: the first page for a kind, and the pages after it. Only the newest read counts: a read that
// is overtaken (another kind, a retry, the screen gone) is aborted and its answer is dropped, the same way as for every
// other read (`createLatest` in gatewaySession.ts). Not React: the screen subscribes to `state`.

import type { Gateway, LogItem } from '../../api/gateway'
import { createLatest } from '../../api/gatewaySession'

export interface LogFeedState {
  phase: 'loading' | 'ready' | 'more' | 'error'
  items: LogItem[]
  next: number | null
  error: unknown
  kind: string
}

export interface LogFeed {
  readonly state: LogFeedState
  /** Reads the first page for this kind (the filter changed, or retry). */
  load(kind?: string): Promise<void>
  /** Reads the page after the last one. */
  more(): Promise<void>
  dispose(): void
}

export function createLogFeed(gateway: Gateway, onChange: (state: LogFeedState) => void): LogFeed {
  const latest = createLatest()
  let state: LogFeedState = { phase: 'loading', items: [], next: null, error: null, kind: '' }
  let disposed = false
  const set = (patch: Partial<LogFeedState>): void => {
    state = { ...state, ...patch }
    if (!disposed) onChange(state)
  }

  const read = async (before: number | undefined, replace: boolean): Promise<void> => {
    const signal = latest.begin()
    set({ phase: replace ? 'loading' : 'more' })
    try {
      const page = await gateway.getLog({ ...(state.kind ? { kind: state.kind } : {}), ...(before !== undefined ? { before } : {}) }, signal)
      if (signal.aborted) return
      set({ items: replace ? page.items : [...state.items, ...page.items], next: page.next, phase: 'ready' })
    } catch (error) {
      if (signal.aborted) return
      // A 401 has already ended the session through the guarded gateway; whatever is shown here is any other failure.
      set(replace ? { items: [], next: null, error, phase: 'error' } : { error, phase: 'error' })
    }
  }

  const feed: LogFeed = {
    get state() {
      return state
    },
    load(kind = state.kind) {
      // The old kind's rows and cursor must not outlive the filter change: a "more" pressed meanwhile would mix kinds.
      state = { ...state, kind, items: [], next: null }
      return read(undefined, true)
    },
    more() {
      return state.next === null ? Promise.resolve() : read(state.next, false)
    },
    dispose() {
      disposed = true
      latest.abort()
    },
  }
  return feed
}
