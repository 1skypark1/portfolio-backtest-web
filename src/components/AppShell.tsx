// Page frame: the navigation (bottom tabs, icon rail or sidebar by width) and the screen it selects. One run feeds
// everything under it, so the display, the panels and the detail charts always agree.

import { useEffect, useMemo, useState } from 'react'
import type { LoadedData } from '../data/loadData'
import { createMoney } from '../lib/format'
import { useStore } from '../state/store'
import { useBacktest } from '../state/useBacktest'
import { LabScreen } from './shell/LabScreen'
import { LockedScreen, Nav, TABS, type TabId } from './shell/Nav'
import { SettingsDialog } from './shell/SettingsDialog'
import { useAppWidth } from './shell/useAppWidth'
import { AccountScreen } from '../features/account/AccountScreen'
import { MarketScreen } from '../features/market/MarketScreen'
import { hashForTab, tabFromHash } from '../features/account/route'
import { RunContext } from './RunContext'

export { daysSince } from './shell/DataFreshness'

export function AppShell({ data }: { data: LoadedData }) {
  const { state } = useStore()
  const view = useBacktest(data.dataset, state.portfolios, state.settings)
  const money = useMemo(() => createMoney(view.conversion.displayCurrency, view.conversion.factor), [view.conversion.displayCurrency, view.conversion.factor])
  const run = useMemo(() => ({ view, money, data }), [view, money, data])
  // The address names the tab (`#/rebalance`), so a notification can open a screen and Back returns to the last tab.
  const [tab, setTab] = useState<TabId>(() => tabFromHash(window.location.hash) ?? 'lab')
  useEffect(() => {
    const follow = (): void => {
      // Back from `#/home` to the bare address is the lab, where the app starts.
      const next = tabFromHash(window.location.hash) ?? (window.location.hash === '' ? 'lab' : null)
      if (next) setTab(next)
    }
    window.addEventListener('hashchange', follow)
    // The lab's own store clears whatever hash the page opened with (a shared-configuration link), which would drop the
    // tab a notification opened. It does so in an effect that runs after this one, so the tab is written back after it.
    const opened = tabFromHash(window.location.hash)
    if (opened && opened !== 'lab') queueMicrotask(() => window.history.replaceState(null, '', `${window.location.pathname}${window.location.search}${hashForTab(opened)}`))
    return () => window.removeEventListener('hashchange', follow)
  }, [])
  const [settingsOpen, setSettingsOpen] = useState(false)
  // Said aloud when a locked tab is chosen: the screen change alone tells a screen reader nothing.
  const [announcement, setAnnouncement] = useState('')
  const select = (next: TabId): void => {
    setTab(next)
    if (window.location.hash !== hashForTab(next)) window.location.hash = hashForTab(next)
    const info = TABS.find((t) => t.id === next)!
    setAnnouncement(info.locked ? `${info.label}: 계좌를 연결한 뒤에 열립니다.` : '')
  }
  const [appWidth, appRef] = useAppWidth<HTMLDivElement>()
  const current = TABS.find((t) => t.id === tab)!

  // One stable tree for the splash and the loaded page, so the element that carries the width observer is not replaced
  // when the first run returns (useAppWidth would cope with a replacement too, but the layout should not remount).
  // Only until the first run returns the splash shows. After that the last result stays up while the next one computes.
  const loading = view.status === 'loading'

  return (
    <RunContext.Provider value={run}>
      <div className="app" ref={appRef} data-testid="app">
        {loading ? (
          <div className="splash" role="status" data-testid="computing">
            계산하는 중입니다.
          </div>
        ) : (
          <>
            <div className="shell">
              <Nav tab={tab} onSelect={select} onOpenSettings={() => setSettingsOpen(true)} />
              <main className="view">
                {/* The lab stays mounted behind a locked tab, so coming back finds the panel, chart and zoom as they were. */}
                <div className="view__pane" hidden={tab !== 'lab'}>
                  <LabScreen data={data} appWidth={appWidth} onOpenSettings={() => setSettingsOpen(true)} />
                </div>
                {tab === 'market' && !current.locked ? <MarketScreen /> : null}
                {tab !== 'lab' && tab !== 'market' && !current.locked ? <AccountScreen tab={tab} onOpenTab={select} /> : null}
                {current.locked ? <LockedScreen tab={current} /> : null}
              </main>
              <p className="visually-hidden" role="status">
                {announcement}
              </p>
            </div>
            <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} data={data} />
          </>
        )}
      </div>
    </RunContext.Provider>
  )
}
