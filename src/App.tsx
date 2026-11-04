import { useEffect, useMemo, useState } from 'react'
import { AppShell } from './components/AppShell'
import { MissingDataScreen } from './components/MissingDataScreen'
import { UnavailableScreen } from './components/UnavailableScreen'
import { loadData, type LoadedData, type LoadResult } from './data/loadData'
import { StoreProvider } from './state/store'

function Workbench({ data }: { data: LoadedData }) {
  const knownAssets = useMemo(() => new Set(Object.keys(data.dataset.assets)), [data.dataset])
  return (
    <StoreProvider knownAssets={knownAssets}>
      <AppShell data={data} />
    </StoreProvider>
  )
}

export default function App() {
  const [load, setLoad] = useState<LoadResult | null>(null)

  useEffect(() => {
    let current = true
    // loadData does not reject, but the splash must never outlive a surprise: a rejection becomes a screen too.
    void loadData()
      .catch((error: unknown): LoadResult => ({ status: 'unavailable', kind: 'unexpected', message: `데이터를 여는 중에 예기치 않은 오류가 났습니다: ${error instanceof Error ? error.message : String(error)}` }))
      .then((result) => {
        if (current) setLoad(result)
      })
    return () => {
      current = false
    }
  }, [])

  if (!load) {
    return (
      <div className="splash" role="status">
        데이터를 읽는 중입니다.
      </div>
    )
  }
  if (load.status === 'unavailable') return <UnavailableScreen kind={load.kind} message={load.message} />
  if (load.status === 'missing') {
    return <MissingDataScreen baseUrl={load.baseUrl} problems={load.problems} invalid={load.invalid} onLoaded={(data) => setLoad({ status: 'ready', data })} />
  }
  return <Workbench data={load.data} />
}
