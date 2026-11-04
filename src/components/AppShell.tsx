// Page frame: the navigation (bottom tabs, icon rail or sidebar by width) and the screen it selects. One run feeds
// everything under it, so the display, the panels and the detail charts always agree.

import { useMemo, useRef, useState } from 'react'
import type { LoadedData } from '../data/loadData'
import { createMoney } from '../lib/format'
import { useStore } from '../state/store'
import { useBacktest } from '../state/useBacktest'
import { LabScreen } from './shell/LabScreen'
import { LockedScreen, Nav, TABS, type TabId } from './shell/Nav'
import { SettingsDialog } from './shell/SettingsDialog'
import { useAppWidth } from './shell/useAppWidth'
import { RunContext } from './RunContext'

export { daysSince } from './shell/DataFreshness'

export function AppShell({ data }: { data: LoadedData }) {
  const { state } = useStore()
  const view = useBacktest(data.dataset, state.portfolios, state.settings)
  const money = useMemo(() => createMoney(view.conversion.displayCurrency, view.conversion.factor), [view.conversion.displayCurrency, view.conversion.factor])
  const run = useMemo(() => ({ view, money, data }), [view, money, data])
  const [tab, setTab] = useState<TabId>('lab')
  const [settingsOpen, setSettingsOpen] = useState(false)
  const appRef = useRef<HTMLDivElement>(null)
  const appWidth = useAppWidth(appRef)
  const current = TABS.find((t) => t.id === tab)!

  return (
    <RunContext.Provider value={run}>
      <div className="app" ref={appRef} data-testid="app">
        <div className="shell">
          <Nav tab={tab} onSelect={setTab} onOpenSettings={() => setSettingsOpen(true)} />
          <main className="view">
            {/* The lab stays mounted behind a locked tab, so coming back finds the panel, chart and zoom as they were. */}
            <div className="view__pane" hidden={current.locked}>
              <LabScreen data={data} appWidth={appWidth} onOpenSettings={() => setSettingsOpen(true)} />
            </div>
            {current.locked ? <LockedScreen tab={current} /> : null}
          </main>
        </div>
        <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} data={data} />
      </div>
    </RunContext.Provider>
  )
}
