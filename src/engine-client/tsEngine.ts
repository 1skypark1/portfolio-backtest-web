// The current engine, behind the seam. It goes away with src/engine/*; types.ts stays.

import { compareBacktests } from '../engine/index'
import type { Dataset } from '../engine/types'
import type { EngineApi } from './types'

export function createTsEngine(): EngineApi {
  let loaded: Dataset | null = null
  return {
    // The engine checks and caches per dataset object, so loading is just keeping the reference.
    load(dataset) {
      loaded = dataset
    },
    compare(portfolios, options) {
      if (!loaded) throw new Error('데이터셋이 로드되지 않았습니다.')
      return compareBacktests(loaded, portfolios, options)
    },
    // Every result array is allocated fresh by the simulation and read by nothing else afterwards.
    transferResults: true,
  }
}
