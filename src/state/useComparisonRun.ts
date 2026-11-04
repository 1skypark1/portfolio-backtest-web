// A second, lower-priority comparison for the screen's "what would switching do" hints. It shares the engine worker
// with the main run but queues behind it, and it answers `null` until a result for exactly these inputs has arrived.
// An engine failure also reads as `null`: a hint is allowed to be missing, the main run reports real failures.

import { useEffect, useState } from 'react'
import { getEngineClient } from '../engine-client'
import type { Dataset } from '../engine/types'
import type { ComparisonRun } from './runComparison'
import type { PortfolioDraft, Settings } from './types'

const PREVIEW_CHANNEL = 'preview'

/** Pass `settings: null` to stay idle. */
export function useComparisonRun(dataset: Dataset, portfolios: readonly PortfolioDraft[], settings: Settings | null): ComparisonRun | null {
  const [done, setDone] = useState<{ portfolios: readonly PortfolioDraft[]; settings: Settings; run: ComparisonRun } | null>(null)
  useEffect(() => {
    if (!settings) return
    let current = true
    getEngineClient()
      .run(dataset, portfolios, settings, PREVIEW_CHANNEL)
      .then(
        (outcome) => {
          if (current && outcome.status === 'ok') setDone({ portfolios, settings, run: outcome.run })
        },
        () => undefined,
      )
    return () => {
      current = false
    }
  }, [dataset, portfolios, settings])
  return settings && done && done.portfolios === portfolios && done.settings === settings ? done.run : null
}
