// The lab tab and its own gate: dataset read, the engine's check of it, the first run, the saved configuration. A
// failure at any of these shows here and nowhere else, so the account and market tabs open without the lab
// (docs/CONTRACT.md §8.13 N2; the notification links must work on a phone whose engine cannot start).

import { useEffect, useMemo, type ComponentType } from 'react'
import type { LoadedData, LoadResult } from '../data/loadData'
import type { LabPortfolios } from '../state/types'
import { createMoney } from '../lib/format'
import { StoreProvider, useStore, type ShareRequest } from '../state/store'
import { useBacktest } from '../state/useBacktest'
import { MissingDataScreen } from './MissingDataScreen'
import { RunContext } from './RunContext'
import { UnavailableScreen } from './UnavailableScreen'
import { UnreachedScreen, type Again } from './Unreached'
import type { DataUpdate } from './shell/DataUpdateNotice'
import { LabScreen } from './shell/LabScreen'

/** What a screen under the run is given. The phone draws its own (src/phone/PhoneLabPast). */
export interface LabScreenProps extends LabViewProps {
  data: LoadedData
}

interface LabViewProps {
  update: DataUpdate | null
  appWidth: number
  onOpenSettings(): void
}

interface Props extends LabViewProps {
  load: LoadResult | null
  again: Again
  onLoaded(data: LoadedData): void
  share: ShareRequest | null
  /** The forecast copies a portfolio from here. */
  onPortfolios(lab: LabPortfolios): void
  /** Only what is drawn: the store and the run stay mounted when it changes, as a rotated phone does. */
  screen?: ComponentType<LabScreenProps>
}

export function LabTab({ load, again, onLoaded, share, onPortfolios, screen = LabScreen, ...viewProps }: Props) {
  if (!load) {
    return (
      <div className="splash" role="status">
        데이터를 읽는 중입니다.
      </div>
    )
  }
  if (load.status === 'unavailable') return <UnavailableScreen kind={load.kind} message={load.message} />
  if (load.status === 'unreached') return <UnreachedScreen again={again} />
  if (load.status === 'missing') return <MissingDataScreen baseUrl={load.baseUrl} problems={load.problems} invalid={load.invalid} onLoaded={onLoaded} />
  return <LabWorkbench data={load.data} share={share} onPortfolios={onPortfolios} screen={screen} {...viewProps} />
}

function LabWorkbench({ data, share, onPortfolios, ...viewProps }: LabViewProps & { data: LoadedData; share: ShareRequest | null; onPortfolios(lab: LabPortfolios): void; screen: ComponentType<LabScreenProps> }) {
  const knownAssets = useMemo(() => new Set(Object.keys(data.dataset.assets)), [data.dataset])
  return (
    <StoreProvider knownAssets={knownAssets} share={share}>
      <PortfolioHandoff onPortfolios={onPortfolios} />
      <LabRun data={data} {...viewProps} />
    </StoreProvider>
  )
}

/** Tells the shell what portfolios the lab holds, so the forecast can offer them for copying. */
function PortfolioHandoff({ onPortfolios }: { onPortfolios(lab: LabPortfolios): void }) {
  const { state } = useStore()
  const { portfolios, settings } = state
  useEffect(() => {
    onPortfolios({ portfolios, commonRule: settings.rebalance })
  }, [onPortfolios, portfolios, settings.rebalance])
  return null
}

// One run feeds everything under it, so the display, the panels and the detail charts always agree.
function LabRun({ data, screen: Screen, ...viewProps }: LabViewProps & { data: LoadedData; screen: ComponentType<LabScreenProps> }) {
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
      <Screen data={data} {...viewProps} />
    </RunContext.Provider>
  )
}
