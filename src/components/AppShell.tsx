// Page frame: the navigation (bottom tabs, icon rail or sidebar by width) and the screen it selects. It owns the
// address and nothing else: each tab brings its own gate (the lab's is src/components/LabTab.tsx). A phone-width app has
// four tabs, a head with 내 메뉴, a warning line and its own screen components (src/phone); from 768 nothing of that is drawn.

import { lazy, Suspense, useEffect, useState } from 'react'
import { useLabData } from '../data/useLabData'
import { useMarketData } from '../data/useMarketData'
import type { ShareRequest } from '../state/store'
import { LockedScreen, Nav, TABS, type TabId } from './shell/Nav'
import { watchKeyboardClose } from './shell/scrollReset'
import { SettingsDialog } from './shell/SettingsDialog'
import { SettingsData } from '../phone/settingsData'
import { BREAKPOINTS, useAppWidth } from './shell/useAppWidth'
import '../phone/kit.css'
import { PhoneHead } from '../phone/PhoneHead'
import { TabMenu } from '../phone/TabMenu'
import { useKeptScroll } from '../phone/useKeptScroll'
import { PhoneHome } from '../phone/PhoneHome'
import { WarningLine } from '../phone/WarningLine'
import { RequestLines } from '../phone/RequestLines'
import type { LabPortfolios } from '../state/types'
import { initialTab, openTab, useRouter } from '../router/router'
import { defaultTab, isAccountTab } from '../router/tabs'

const PhoneLabPast = lazy(() => import('../phone/PhoneLabPast').then((m) => ({ default: m.PhoneLabPast })))
const PhoneLabFuture = lazy(() => import('../phone/PhoneLabFuture').then((m) => ({ default: m.PhoneLabFuture })))
const PhoneMarket = lazy(() => import('../phone/PhoneMarket').then((m) => ({ default: m.PhoneMarket })))

export { daysSince } from './shell/DataFreshness'

export function AppShell() {
  const [appWidth, appRef] = useAppWidth<HTMLDivElement>()
  const phone = appWidth < BREAKPOINTS.tablet
  // The address names the tab (`#/rebalance`), so a notification can open a screen and Back returns to the last tab.
  const [tab, setTab] = useState<TabId>(() => initialTab(defaultTab(phone)))
  // A share link waits here until the lab, which owns the configuration, is open to take it.
  const [share, setShare] = useState<ShareRequest | null>(null)
  // One listener for the whole address: it names the tab and may carry a share link.
  const [settingsOpen, setSettingsOpen] = useState(false)
  // On a phone the settings are a sheet over a screen: they leave with it, as 내 메뉴 does (Back).
  const showTab = (next: typeof tab): void => {
    setTab(next)
    if (phone) setSettingsOpen(false)
  }
  useRouter({ onTab: showTab, defaultTab: () => defaultTab(phone), onShare: (hash) => setShare((prev) => ({ hash, seq: (prev?.seq ?? 0) + 1 })) })
  const [labPortfolios, setLabPortfolios] = useState<LabPortfolios | null>(null)
  // Once a heavy tab has been opened it stays mounted, so state, zoom, scroll and inputs survive tab switches.
  const [labOpened, setLabOpened] = useState(tab === 'lab')
  if (tab === 'lab' && !labOpened) setLabOpened(true)
  const [forecastOpened, setForecastOpened] = useState(tab === 'forecast')
  if (tab === 'forecast' && !forecastOpened) setForecastOpened(true)
  const { load, setLoad, again, update } = useLabData(labOpened || forecastOpened)
  // Preload the chart chunk in parallel when Lab opens so Suspense doesn't stall canvas reveal.
  useEffect(() => {
    if (labOpened) void import('./charts/EChart').catch(() => undefined)
  }, [labOpened])
  // Said aloud when a locked tab is chosen: the screen change alone tells a screen reader nothing.
  const [announcement, setAnnouncement] = useState('')
  const select = (next: TabId): void => {
    setTab(next)
    openTab(next)
    const info = TABS.find((t) => t.id === next)!
    setAnnouncement(info.locked ? `${info.label}: 계좌를 연결한 뒤에 열립니다.` : '')
  }
  const openHome = (): void => {
    select('home')
    // The warning line that was pressed is not on the home screen.
    requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="tab-home"]')?.focus())
  }
  // If iOS scrolls the document for the keyboard, put it back once the keyboard is gone (see scrollReset.ts).
  useEffect(() => watchKeyboardClose(window), [])
  const current = TABS.find((t) => t.id === tab)!
  const marketOpen = tab === 'market' && !current.locked
  const [marketOpened, setMarketOpened] = useState(marketOpen)
  if (marketOpen && !marketOpened) setMarketOpened(true)
  const market = useMarketData(marketOpen)
  const view = useKeptScroll<HTMLElement>(tab, phone)

  return (
    <div className="app" ref={appRef} data-testid="app" data-phone={phone}>
      {/* The phone's 내 메뉴 shows the settings in its own sheet. */}
      <SettingsData.Provider value={load?.status === 'ready' ? load.data : null}>
      <div className="shell">
        <Nav tab={tab} onSelect={select} onOpenSettings={() => setSettingsOpen(true)} phone={phone} />
        <div className="shell__warn">
          {/* The phone's home, which `#/rebalance` also opens, says the warnings itself. */}
          {phone && tab !== 'home' && tab !== 'rebalance' ? <WarningLine onOpenHome={openHome} /> : null}
          {/* A halt that hangs or failed is said on every tab, at every width. */}
          <RequestLines />
        </div>
        {phone ? <PhoneHead tab={tab} onBack={() => select('home')} /> : null}
        {phone && !isAccountTab(tab) && !current.locked ? <TabMenu tab={tab} onOpenTab={select} /> : null}
        <main className="view" ref={view}>
          {/* Heavy tabs mount on first visit and stay mounted behind other tabs so state, zoom and scroll survive switches. */}
          {labOpened ? (
            <div className="view__pane" hidden={tab !== 'lab'}>
              <Suspense fallback={<div className="splash" role="status">화면을 불러오는 중입니다.</div>}>
                <PhoneLabPast phone={phone} load={load} again={again} update={update} onLoaded={(data) => setLoad({ status: 'ready', data })} share={share} onPortfolios={setLabPortfolios} appWidth={appWidth} onOpenSettings={() => setSettingsOpen(true)} />
              </Suspense>
            </div>
          ) : null}
          {forecastOpened ? (
            <div className="view__pane" hidden={tab !== 'forecast'}>
              <Suspense fallback={<div className="splash" role="status">화면을 불러오는 중입니다.</div>}>
                <PhoneLabFuture phone={phone} load={load} again={again} onLoaded={(data) => setLoad({ status: 'ready', data })} lab={labPortfolios} appWidth={appWidth} onOpenSettings={() => setSettingsOpen(true)} visible={tab === 'forecast'} onLogin={() => select('home')} />
              </Suspense>
            </div>
          ) : null}
          {marketOpened ? (
            <div className="view__pane" hidden={!marketOpen}>
              <Suspense fallback={<div className="splash" role="status">화면을 불러오는 중입니다.</div>}>
                <PhoneMarket phone={phone} state={market.load} again={market.again} />
              </Suspense>
            </div>
          ) : null}
          {isAccountTab(tab) && !current.locked ? <PhoneHome phone={phone} tab={tab} onOpenTab={select} held={{ market: market.load?.status === 'ready', lab: load?.status === 'ready' }} /> : null}
          {current.locked ? <LockedScreen tab={current} /> : null}
        </main>
        <p className="visually-hidden" role="status">
          {announcement}
        </p>
      </div>
      </SettingsData.Provider>
      <SettingsDialog open={settingsOpen} onClose={() => setSettingsOpen(false)} data={load?.status === 'ready' ? load.data : null} />
    </div>
  )
}
