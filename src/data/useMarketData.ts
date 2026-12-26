import { useEffect, useState } from 'react'
import { loadMarket, type MarketLoad } from './loadMarket'
import { revalidationFetch, useForegroundRevalidation } from './useForegroundRevalidation'
import type { Again } from '../components/Unreached'

export function useMarketData(open: boolean): { load: MarketLoad | null; again: Again } {
  const [visited, setVisited] = useState(open)
  const [load, setLoad] = useState<MarketLoad | null>(null)
  if (open && !visited) setVisited(true)

  // The first read starts when the tab is opened. The data and throttle then belong to the app.
  const [attempt, setAttempt] = useState(0)
  const [settled, setSettled] = useState(-1)
  useEffect(() => {
    if (!visited) return
    let current = true
    void loadMarket(undefined, attempt === 0 ? fetch : revalidationFetch).then((result) => {
      if (!current) return
      setLoad((known) => (known?.status === 'ready' ? known : result))
      setSettled(attempt)
    })
    return () => { current = false }
  }, [visited, attempt])

  useForegroundRevalidation({ enabled: visited, requestInProgress: load === null }, async (fetcher) => {
    const result = await loadMarket(undefined, fetcher)
    if (result.status !== 'ready') {
      // An answer also ends "not received": it may be that the file is not there.
      if (result.status !== 'unreached') setLoad((current) => (current?.status === 'unreached' ? result : current))
      return
    }
    setLoad((current) => current?.status === 'ready' && current.file.generatedAt === result.file.generatedAt ? current : result)
  })

  return { load, again: { reading: settled !== attempt, read: () => setAttempt((n) => n + 1) } }
}
