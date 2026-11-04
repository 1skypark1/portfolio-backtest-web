// The code that runs on the engine's side of the boundary: it keeps the dataset and answers run requests with a whole
// comparison (currency conversion, prediction-miss rerun, failure naming), so a UI run is one round trip.
// It knows nothing about Worker, so the same host serves the real worker and the in-process fallback.

import { runComparison } from '../state/runComparison'
import type { CompareResult, Dataset } from '../engine/types'
import { collectTransferables } from './transfer'
import type { EngineApi, FromWorker, ToWorker } from './types'

export type Reply = (message: FromWorker, transfer: Transferable[]) => void

export function createHost(engine: EngineApi, reply: Reply): (message: ToWorker) => Promise<void> {
  let dataset: Dataset | null = null
  let loadError: string | null = null
  // Requests are handled strictly in arrival order, even when `load` or `compare` is asynchronous.
  let queue: Promise<void> = Promise.resolve()

  const handle = async (message: ToWorker): Promise<void> => {
    if (message.type === 'load') {
      try {
        await engine.load(message.dataset)
        dataset = message.dataset
        loadError = null
      } catch (error) {
        dataset = null
        loadError = `데이터셋을 엔진에 올리지 못했습니다: ${describe(error)}`
      }
      return
    }
    try {
      if (!dataset) throw new Error(loadError ?? '데이터셋이 엔진에 올라가 있지 않습니다.')
      if (message.type === 'compare') {
        const results: CompareResult[] = []
        for (const job of message.jobs) results.push(await engine.compare(job.portfolios, job.options))
        reply({ type: 'compared', id: message.id, results }, engine.transferResults ? collectTransferables(results) : [])
        return
      }
      const run = await runComparison(engine, dataset, message.drafts, message.settings)
      reply({ type: 'result', id: message.id, run }, engine.transferResults ? collectTransferables(run.results) : [])
    } catch (error) {
      reply({ type: 'error', id: message.id, message: `계산에 실패했습니다: ${describe(error)}` }, [])
    }
  }

  return (message) => {
    // A reply that cannot be posted must not break the chain for the requests behind it.
    queue = queue.then(() => handle(message)).catch(() => undefined)
    return queue
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
