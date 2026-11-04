import { useEffect, useMemo, useState } from 'react'
import { AppShell } from './components/AppShell'
import { MissingDataScreen } from './components/MissingDataScreen'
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
    void loadData().then((result) => {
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
  if (load.status === 'missing') {
    return <MissingDataScreen baseUrl={load.baseUrl} problems={load.problems} invalid={load.invalid} onLoaded={(data) => setLoad({ status: 'ready', data })} />
  }
  return <Workbench data={load.data} />
}
