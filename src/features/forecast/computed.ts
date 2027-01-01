// What the computations made from the plan share (forecastSession.ts, useScenarios.ts): when an answer belongs to what is
// on screen, when what was computed is dropped, and how the workers that keep a plan are ended.

import { useCallback, useState, type Dispatch, type SetStateAction } from 'react'
import { forgetSearches, getForecastClient } from '../../engine-client'
import type { Dataset } from '../../engine/types'

/** Long enough that a burst of keystrokes starts one long computation, short enough to go unnoticed beside it. */
export const DEBOUNCE_MS = 300

/** What an answer was computed from: the plan (by content) and the dataset. */
export interface Asked {
  key: string
  dataset: Dataset
}

export const answers = (entry: Asked | null, key: string | null, dataset: Dataset): boolean =>
  key !== null && entry !== null && entry.key === key && entry.dataset === dataset

/**
 * State that is gone once `wipes` moves, which is when the plan is taken off the screen (planSync.ts). It is dropped during
 * that render, so that old figures are never drawn beside the emptied form.
 */
export function useDroppedOnWipe<S>(wipes: number, nothing: S): [S, Dispatch<SetStateAction<S>>] {
  const [kept, setKept] = useState({ wipes, value: nothing })
  const current = kept.wipes === wipes ? kept : { wipes, value: nothing }
  if (current !== kept) setKept(current)
  const set = useCallback((update: SetStateAction<S>) => {
    setKept((previous) => {
      const value = typeof update === 'function' ? (update as (value: S) => S)(previous.value) : update
      return value === previous.value ? previous : { ...previous, value }
    })
  }, [])
  return [current.value, set]
}

/**
 * Ends the forecast's worker and every search worker, idle or not. A worker keeps what it was told (an engine that ran a
 * whole search also keeps it, plan and all), so a plan that leaves the screen at a logout must not stay in one.
 */
export function forgetComputations(): void {
  getForecastClient().forget()
  forgetSearches()
}
