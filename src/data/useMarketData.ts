import { useEffect, useState } from 'react'
import { loadMarket, type MarketLoad } from './loadMarket'
import { useForegroundRevalidation } from './useForegroundRevalidation'

export function useMarketData(open: boolean): MarketLoad | null {
  const [visited, setVisited] = useState(open)
  const [load, setLoad] = useState<MarketLoad | null>(null)
  if (open && !visited) setVisited(true)

  // The first read starts when the tab is opened. The data and throttle then belong to the app.
  useEffect(() => {
    if (!visited) return
    let current = true
    void loadMarket().then((result) => {
      if (current) setLoad(result)
    })
    return () => { current = false }
  }, [visited])

  const checkStatus = !visited ? 'disabled' : load === null ? 'loading' : 'ready'
  useForegroundRevalidation(checkStatus, async (fetcher) => {
    const result = await loadMarket(undefined, fetcher)
    if (result.status !== 'ready') return
    setLoad((current) => current?.status === 'ready' && current.file.generatedAt === result.file.generatedAt ? current : result)
  })

  return load
}
