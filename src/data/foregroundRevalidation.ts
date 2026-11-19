export interface ForegroundRevalidation {
  lastCheckAt: number
  pendingReturn: boolean
  checking: boolean
}

export const initialForegroundRevalidation: ForegroundRevalidation = {
  lastCheckAt: -Infinity,
  pendingReturn: false,
  checking: false,
}

type Event =
  | { type: 'returned' }
  | { type: 'check'; now: number; visible: boolean; requestInProgress: boolean }
  | { type: 'settled' }
  | { type: 'disabled' }

export function advanceForegroundRevalidation(state: ForegroundRevalidation, event: Event): ForegroundRevalidation {
  switch (event.type) {
    case 'returned':
      return { ...state, pendingReturn: true }
    case 'settled':
      return { ...state, checking: false }
    case 'disabled':
      return { ...state, checking: false, pendingReturn: false }
    case 'check': {
      if (!state.pendingReturn || state.checking || event.requestInProgress || !event.visible) return state
      // Wall time includes time spent asleep. A clock set backward should allow a new check.
      const elapsed = event.now - state.lastCheckAt
      if (elapsed >= 0 && elapsed < 60_000) return { ...state, pendingReturn: false }
      return { lastCheckAt: event.now, pendingReturn: false, checking: true }
    }
  }
}

// The newest server generation the app has seen, from an automatic check or from a manual reload. Both paths record
// into it, and whether to offer a reload is decided against the generation on screen at render time, never against
// the one a check started from: a reload that lands while a check is in flight changes what is on screen.
export function newDataAvailable(displayed: string, observed: string | null): boolean {
  return observed !== null && observed !== displayed
}
