// Page frame: the navigation (bottom tabs, icon rail or sidebar by width) and the screen it selects. It owns the
// address and nothing else: each tab brings its own gate (the lab's is src/components/LabTab.tsx).

import { useEffect, useState } from 'react'
import { useLabData } from '../data/useLabData'
import { useMarketData } from '../data/useMarketData'
import type { ShareRequest } from '../state/store'
import { LabTab } from './LabTab'
import { LockedScreen, Nav, TABS, type TabId } from './shell/Nav'
import { watchKeyboardClose } from './shell/scrollReset'
import { SettingsDialog } from './shell/SettingsDialog'
import { useAppWidth } from './shell/useAppWidth'
import { AccountScreen } from '../features/account/AccountScreen'
import { MarketView } from '../features/market/MarketScreen'
import { ForecastScreen } from '../features/forecast/ForecastScreen'
import type { LabPortfolios } from '../state/types'
import { initialTab, openTab, useRouter } from '../router/router'
import { isAccountTab } from '../router/tabs'

export { daysSince } from './shell/DataFreshness'

export function AppShell() {
  const { load, setLoad, update } = useLabData()
  // The address names the tab (`#/rebalance`), so a notification can open a screen and Back returns to the last tab.
  const [tab, setTab] = useState<TabId>(initialTab)
  // A share link waits here until the lab, which owns the configuration, is open to take it.
  const [share, setShare] = useState<ShareRequest | null>(null)
  // One listener for the whole address: it names the tab and may carry a share link.
  useRouter({ onTab: setTab, onShare: (hash) => setShare((prev) => ({ hash, seq: (prev?.seq ?? 0) + 1 })) })
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [labPortfolios, setLabPortfolios] = useState<LabPortfolios | null>(null)
  // Once the forecast has been opened it stays mounted, so what was typed is still there on the way back.
  const [forecastOpened, setForecastOpened] = useState(tab === 'forecast')
  if (tab === 'forecast' && !forecastOpened) setForecastOpened(true)
  // Said aloud when a locked tab is chosen: the screen change alone tells a screen reader nothing.
  const [announcement, setAnnouncement] = useState('')
  const select = (next: TabId): void => {
    setTab(next)
    openTab(next)
    const info = TABS.find((t) => t.id === next)!
    setAnnouncement(info.locked ? `${info.label}: 계좌를 연결한 뒤에 열립니다.` : '')
  }
  const [appWidth, appRef] = useAppWidth<HTMLDivElement>()
  // If iOS scrolls the document for the keyboard, put it back once the keyboard is gone (see scrollReset.ts).
  useEffect(() => watchKeyboardClose(window), [])
  const current = TABS.find((t) => t.id === tab)!
  const marketOpen = tab === 'market' && !current.locked
  const marketLoad = useMarketData(marketOpen)

  return (
    <div className="app" ref={appRef} data-testid="app">
      <div className="shell">
        <Nav tab={tab} onSelect={select} onOpenSettings={() => setSettingsOpen(true)} />
        <main className="view">
          {/* The lab stays mounted behind another tab, so coming back finds the panel, chart and zoom as they were. */}
          <div className="view__pane" hidden={tab !== 'lab'}>
            <LabTab load={load} update={update} onLoaded={(data) => setLoad({ status: 'ready', data })} share={share} onPortfolios={setLabPortfolios} appWidth={appWidth} onOpenSettings={() => setSettingsOpen(true)} />
          </div>
          {forecastOpened ? (
            <div className="view__pane" hidden={tab !== 'forecast'}>
              <ForecastScreen load={load} onLoaded={(data) => setLoad({ status: 'ready', data })} lab={labPortfolios} appWidth={appWidth} onOpenSettings={() => setSettingsOpen(true)} visible={tab === 'forecast'} onLogin={() => select('home')} />
            </div>
          ) : null}
          {marketOpen ? <MarketView state={marketLoad} /> : null}
          {isAccountTab(tab) && !current.locked ? <AccountScreen tab={tab} onOpenTab={select} /> : null}
          {current.locked ? <LockedScreen tab={current} /> : null}
        </main>
        <p className="visually-hidden" role="status">
          {announcement}
        </p>
      </div>
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} data={load?.status === 'ready' ? load.data : null} />
    </div>
  )
}
