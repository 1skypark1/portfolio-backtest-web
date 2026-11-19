// The lab's data gate, owned by the app shell but never in any other tab's way: the read starts at once, in the
// background, and its outcome (data, missing, engine unavailable) is only shown where the lab is.

import { useEffect, useRef, useState } from 'react'
import { dataBaseUrl, fetchJson, loadData, manifestError, type LoadResult } from './loadData'
import { generatedAtTime } from './generatedAge'
import type { Manifest } from './types'
import { revalidationFetch, useForegroundRevalidation } from './useForegroundRevalidation'

async function readUpdatedLab(fetcher: typeof fetch) {
  const result = await loadData(dataBaseUrl(), fetcher)
  if (result.status !== 'ready') return null
  const { dataset, manifest } = result.data
  // A publish can replace the two files between requests, even when the market cutoff stayed the same.
  return dataset.generatedAt === manifest.generatedAt && Number.isFinite(generatedAtTime(manifest.generatedAt)) ? result : null
}

export function useLabData() {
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
  const served = load?.status === 'ready' && load.data.origin === 'served' ? load.data : null
  const [updateFor, setUpdateFor] = useState<Manifest | null>(null)
  const [reloading, setReloading] = useState(false)
  const reloadInProgress = useRef(false)

  const canCheck = load !== null && (load.status !== 'ready' || served !== null)
  useForegroundRevalidation(canCheck && !reloading, async (fetcher) => {
    if (!served) {
      const recovered = await readUpdatedLab(fetcher)
      if (recovered) setLoad((current) => current?.status === 'ready' ? current : recovered)
      return
    }
    const result = await fetchJson(`${dataBaseUrl()}manifest.json`, fetcher)
    if (!('value' in result) || manifestError(result.value) !== null) return
    const { generatedAt } = result.value as Manifest
    if (generatedAt !== served.manifest.generatedAt && Number.isFinite(generatedAtTime(generatedAt))) {
      setUpdateFor(served.manifest)
    }
  })

  const reload = async (): Promise<void> => {
    if (!served || updateFor !== served.manifest || reloadInProgress.current) return
    reloadInProgress.current = true
    setReloading(true)
    try {
      const result = await readUpdatedLab(revalidationFetch)
      if (!result || result.data.manifest.generatedAt === served.manifest.generatedAt) return
      setLoad((current) => current?.status === 'ready' && current.data === served ? result : current)
    } finally {
      reloadInProgress.current = false
      setReloading(false)
    }
  }
  return { load, setLoad, update: served !== null && updateFor === served.manifest ? { reload, reloading } : null }
}
