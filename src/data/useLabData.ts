// The lab's data gate, owned by the app shell but never in any other tab's way: the read starts at once, in the
// background, and its outcome (data, missing, engine unavailable) is only shown where the lab is.

import { useEffect, useState } from 'react'
import { loadData, type LoadResult } from './loadData'

export function useLabData(): { load: LoadResult | null; setLoad(result: LoadResult): void } {
  const [load, setLoad] = useState<LoadResult | null>(null)
  useEffect(() => {
    let current = true
    // loadData does not reject, but the gate must never outlive a surprise: a rejection becomes a screen too.
    void loadData()
      .catch((error: unknown): LoadResult => ({ status: 'unavailable', kind: 'unexpected', message: `데이터를 여는 중에 예기치 않은 오류가 났습니다: ${error instanceof Error ? error.message : String(error)}` }))
      .then((result) => {
        if (current) setLoad(result)
      })
    return () => {
      current = false
    }
  }, [])
  return { load, setLoad }
}
