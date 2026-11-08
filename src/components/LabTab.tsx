// The lab tab and its own gate: dataset read, the engine's check of it, the first run, the saved configuration. A
// failure at any of these shows here and nowhere else, so the account and market tabs open without the lab
// (docs/CONTRACT.md §8.13 N2; the notification links must work on a phone whose engine cannot start).

import { useMemo } from 'react'
import type { LoadedData, LoadResult } from '../data/loadData'
import { createMoney } from '../lib/format'
import { StoreProvider, type ShareRequest } from '../state/store'
import { useBacktest } from '../state/useBacktest'
import { useStore } from '../state/store'
import { MissingDataScreen } from './MissingDataScreen'
import { RunContext } from './RunContext'
import { UnavailableScreen } from './UnavailableScreen'
import { LabScreen } from './shell/LabScreen'

interface Props {
  load: LoadResult | null
  onLoaded(data: LoadedData): void
  share: ShareRequest | null
  appWidth: number
  onOpenSettings(): void
}

export function LabTab({ load, onLoaded, share, appWidth, onOpenSettings }: Props) {
  if (!load) {
    return (
      <div className="splash" role="status">
        데이터를 읽는 중입니다.
      </div>
    )
  }
  if (load.status === 'unavailable') return <UnavailableScreen kind={load.kind} message={load.message} />
  if (load.status === 'missing') return <MissingDataScreen baseUrl={load.baseUrl} problems={load.problems} invalid={load.invalid} onLoaded={onLoaded} />
  return <LabWorkbench data={load.data} share={share} appWidth={appWidth} onOpenSettings={onOpenSettings} />
}

function LabWorkbench({ data, share, appWidth, onOpenSettings }: { data: LoadedData; share: ShareRequest | null; appWidth: number; onOpenSettings(): void }) {
  const knownAssets = useMemo(() => new Set(Object.keys(data.dataset.assets)), [data.dataset])
  return (
    <StoreProvider knownAssets={knownAssets} share={share}>
      <LabRun data={data} appWidth={appWidth} onOpenSettings={onOpenSettings} />
    </StoreProvider>
  )
}

// One run feeds everything under it, so the display, the panels and the detail charts always agree.
function LabRun({ data, appWidth, onOpenSettings }: { data: LoadedData; appWidth: number; onOpenSettings(): void }) {
  const { state } = useStore()
  const view = useBacktest(data.dataset, state.portfolios, state.settings)
  const money = useMemo(() => createMoney(view.conversion.displayCurrency, view.conversion.factor), [view.conversion.displayCurrency, view.conversion.factor])
  const run = useMemo(() => ({ view, money, data }), [view, money, data])
  // Only until the first run returns the splash shows. After that the last result stays up while the next one computes.
  if (view.status === 'loading') {
    return (
      <div className="splash" role="status" data-testid="computing">
        계산하는 중입니다.
      </div>
    )
  }
  return (
    <RunContext.Provider value={run}>
      <LabScreen data={data} appWidth={appWidth} onOpenSettings={onOpenSettings} />
    </RunContext.Provider>
  )
}
