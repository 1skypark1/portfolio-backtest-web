// The tabs come from src/router/tabs.ts (one list for the router and this navigation); this file adds their icons.

import type { ReactNode } from 'react'
import { TAB_DEFS, phoneLabelOf, phoneTabOf, type TabId } from '../../router/tabs'
import { ForecastIcon, GearIcon, HomeIcon, LabIcon, LogIcon, MarketIcon, RebalanceIcon, HomeSolidIcon, BacktestSolidIcon, ForecastSolidIcon, MarketSolidIcon } from './icons'

export type { TabId }

export interface TabInfo {
  id: TabId
  label: string
  icon: ReactNode
  /** A tab with nothing to show yet; none is locked since M6b. */
  locked: boolean
}

const ICONS: Record<TabId, ReactNode> = { home: <HomeIcon />, market: <MarketIcon />, rebalance: <RebalanceIcon />, lab: <LabIcon />, forecast: <ForecastIcon />, log: <LogIcon /> }

const PHONE_ICONS: Partial<Record<TabId, ReactNode>> = { home: <HomeSolidIcon />, market: <MarketSolidIcon />, lab: <BacktestSolidIcon />, forecast: <ForecastSolidIcon /> }

export const TABS: readonly TabInfo[] = TAB_DEFS.map((t) => ({ ...t, icon: ICONS[t.id] }))

interface NavProps {
  tab: TabId
  onSelect(tab: TabId): void
  onOpenSettings(): void
  /** A phone-width app shows only the tabs of the phone bar, and marks the one the screen belongs to. */
  phone: boolean
}

/** Bottom tabs on a phone, an icon rail from 768, a labelled sidebar from 1440. The container query in shell.css picks. */
export function Nav({ tab, onSelect, onOpenSettings, phone }: NavProps) {
  const shown = phone ? TABS.filter((t) => phoneTabOf(t.id) === t.id) : TABS
  const currentTab = phone ? phoneTabOf(tab) : tab
  return (
    <nav className="nav" aria-label="주 메뉴" data-testid="nav">
      <p className="nav__brand">포트폴리오 백테스트 랩</p>
      <ul className="nav__list">
        {shown.map((t) => (
          <li key={t.id} className="nav__item">
            <button
              type="button"
              className="tab"
              aria-current={currentTab === t.id ? 'page' : undefined}
              data-locked={t.locked}
              data-testid={`tab-${t.id}`}
              onClick={() => onSelect(t.id)}
            >
              {(phone ? PHONE_ICONS[t.id] : undefined) ?? t.icon}
              <span className="tab__label">{phone ? phoneLabelOf(t.id) : t.label}</span>
            </button>
          </li>
        ))}
      </ul>
      <div className="nav__foot">
        <button type="button" className="tab tab--settings" onClick={onOpenSettings} data-testid="open-settings">
          <GearIcon />
          <span className="tab__label">설정</span>
        </button>
      </div>
    </nav>
  )
}

export function LockedScreen({ tab }: { tab: TabInfo }) {
  return (
    <section className="locked" aria-labelledby="locked-title" data-testid="locked-screen" data-tab={tab.id}>
      <div className="locked__in">
        <h1 className="locked__title" id="locked-title">
          {tab.label}
        </h1>
        <p className="locked__text">계좌를 연결한 뒤에 열립니다.</p>
      </div>
    </section>
  )
}
