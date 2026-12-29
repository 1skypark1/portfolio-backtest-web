// The lab's data gate, owned by the app shell but never in any other tab's way: the read starts at once, in the
// background, and its outcome (data, missing, engine unavailable) is only shown where the lab is.

import { useEffect, useRef, useState } from 'react'
import { dataBaseUrl, fetchJson, loadData, manifestError, type LoadResult } from './loadData'
import { generatedAtTime } from './generatedAge'
import type { Manifest } from './types'
import { newDataAvailable, newestServerGeneration } from './foregroundRevalidation'
import { revalidationFetch, useForegroundRevalidation } from './useForegroundRevalidation'

export function useLabData(enabled = true) {
  const [load, setLoad] = useState<LoadResult | null>(null)
  const [visited, setVisited] = useState(enabled)
  if (enabled && !visited) setVisited(true)
  // Files that were not received are asked for again by hand: the newest request is the one that counts.
  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState(-1)
  useEffect(() => {
    if (!visited) return
    let current = true
    // loadData does not reject, but the gate must never outlive a surprise: a rejection becomes a screen too.
    void loadData(undefined, attempt === 0 ? fetch : revalidationFetch)
      .catch((error: unknown): LoadResult => ({ status: 'unavailable', kind: 'unexpected', message: `데이터를 여는 중에 예기치 않은 오류가 났습니다: ${error instanceof Error ? error.message : String(error)}` }))
      .then((result) => {
        if (!current) return
        setLoad((known) => (known?.status === 'ready' ? known : result))
        setSettled(attempt)
      })
    return () => {
      current = false
    }
  }, [visited, attempt])
  const again = { reading: settled !== attempt, read: () => setAttempt((n) => n + 1) }
  const served = load?.status === 'ready' && load.data.origin === 'served' ? load.data : null
  // Newest server generation seen by a check or a reload; the notice compares it with the screen when rendering.
  const [newest, setNewest] = useState<string | null>(null)
  const record = (generatedAt: string): void => setNewest((known) => newestServerGeneration(known, generatedAt))
  const [reloading, setReloading] = useState(false)
  const reloadInProgress = useRef(false)

  const canCheck = visited && (load?.status !== 'ready' || served !== null)
  useForegroundRevalidation({ enabled: canCheck, requestInProgress: load === null || reloading }, async (fetcher) => {
    if (!served) {
      const recovered = await loadData(undefined, fetcher)
      // An answer also ends "not received": it may be that the files are not there.
      setLoad((current) => (current?.status !== 'ready' && (recovered.status === 'ready' || (current?.status === 'unreached' && recovered.status !== 'unreached')) ? recovered : current))
      return
    }
    const result = await fetchJson(`${dataBaseUrl()}manifest.json`, fetcher)
    if (!('value' in result) || manifestError(result.value) !== null) return
    const { generatedAt } = result.value as Manifest
    if (Number.isFinite(generatedAtTime(generatedAt))) record(generatedAt)
  })

  const updateAvailable = served !== null && newDataAvailable(served.manifest.generatedAt, newest)

  const reload = async (): Promise<void> => {
    if (!served || !updateAvailable || reloadInProgress.current) return
    reloadInProgress.current = true
    setReloading(true)
    try {
      const result = await loadData(undefined, revalidationFetch)
      if (result.status !== 'ready') return
      if (!newDataAvailable(served.manifest.generatedAt, result.data.manifest.generatedAt)) {
        // The server no longer has anything later than the screen (for example it was restored): drop the stale notice.
        setNewest(null)
        return
      }
      record(result.data.manifest.generatedAt)
      setLoad((current) => current?.status === 'ready' && current.data === served ? result : current)
    } finally {
      reloadInProgress.current = false
      setReloading(false)
    }
  }
  return { load, setLoad, again, update: updateAvailable ? { reload, reloading } : null }
}
