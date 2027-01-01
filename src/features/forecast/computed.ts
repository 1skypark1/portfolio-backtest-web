// What goes with the computations made from the plan (forecastSession.ts): when an answer belongs to what is on screen, and
// how the workers that keep a plan are ended.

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
 * Ends the forecast's worker and every search worker, idle or not. A worker keeps what it was told (an engine that ran a
 * whole search also keeps it, plan and all), so a plan that leaves the screen at a logout must not stay in one.
 */
export function forgetComputations(): void {
  getForecastClient().forget()
  forgetSearches()
}
