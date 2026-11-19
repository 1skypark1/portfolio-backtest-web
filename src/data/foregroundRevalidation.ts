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
