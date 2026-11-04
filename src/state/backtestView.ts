// The shape components read, derived from what the session knows and what is on the screen's inputs right now.

import { buildConversion } from './currency'
import type { RunInputs, SessionSnapshot } from './backtestSession'
import type { ComparisonRun } from './runComparison'

export interface BacktestView extends ComparisonRun {
  /** True while the numbers on screen are for an older edit, or could not be refreshed (see `error`). */
  isStale: boolean
  /** True when the results are the last good ones, kept because every portfolio now fails on its weights. */
  held: boolean
  /** `loading`: nothing has come back yet. `error`: the engine failed on the latest run and `error` says why. */
  status: 'loading' | 'ready' | 'error'
  /** Korean, ready to show. */
  error: string | null
  /** Message in to results applied for the run on screen, in milliseconds. `elapsedMs` is the part spent in the engine. */
  roundTripMs: number | null
  /** Results applied so far; changes with every applied run, so a test or a measurement can tell one run from the next. */
  runs: number
  /** Where the engine runs: its own worker, or this thread. */
  mode: 'worker' | 'in-process'
}

function sameInputs(a: RunInputs, b: RunInputs): boolean {
  return a.dataset === b.dataset && a.portfolios === b.portfolios && a.settings === b.settings
}

/** What the screen shows before the first run returns: no results, no failures, amounts shown the way they were asked. */
function emptyRun(current: RunInputs): ComparisonRun {
  return { start: '', end: '', results: [], failures: [], warnings: [], conversion: buildConversion(current.dataset, current.settings, null), elapsedMs: 0 }
}

export function buildView(snapshot: SessionSnapshot, current: RunInputs): BacktestView {
  const meta = { error: snapshot.error, roundTripMs: snapshot.roundTripMs, runs: snapshot.runs, mode: snapshot.mode }
  const { applied, last, held } = snapshot
  if (!applied) return { ...emptyRun(current), isStale: true, held: false, status: snapshot.error ? 'error' : 'loading', ...meta }
  const status = snapshot.error ? 'error' : 'ready'
  if (held && last) return { ...last.run, failures: applied.run.failures, isStale: true, held: true, status, ...meta }
  return { ...applied.run, isStale: snapshot.error !== null || !sameInputs(applied.inputs, current), held: false, status, ...meta }
}
