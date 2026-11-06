// The tabs of docs/design/screen-structure.md, with 시장 between home and rebalance. All are open: the lab and the market
// need no login, home, rebalance and log show the account (src/features/account) after a passkey login. `locked` stays
// for a tab that has nothing to show.

import type { ReactNode } from 'react'
import { GearIcon, HomeIcon, LabIcon, LogIcon, MarketIcon, RebalanceIcon } from './icons'

export type TabId = 'home' | 'market' | 'rebalance' | 'lab' | 'log'

export interface TabInfo {
  id: TabId
  label: string
  icon: ReactNode
  /** A tab with nothing to show yet; none is locked since M6b. */
  locked: boolean
}

export const TABS: readonly TabInfo[] = [
  { id: 'home', label: '홈', icon: <HomeIcon />, locked: false },
  { id: 'market', label: '시장', icon: <MarketIcon />, locked: false },
  { id: 'rebalance', label: '리밸런스', icon: <RebalanceIcon />, locked: false },
  { id: 'lab', label: '실험실', icon: <LabIcon />, locked: false },
  { id: 'log', label: '기록', icon: <LogIcon />, locked: false },
]

interface NavProps {
  tab: TabId
  onSelect(tab: TabId): void
  onOpenSettings(): void
}

/** Bottom tabs on a phone, an icon rail from 768, a labelled sidebar from 1440. The container query in shell.css picks. */
export function Nav({ tab, onSelect, onOpenSettings }: NavProps) {
  return (
    <nav className="nav" aria-label="주 메뉴" data-testid="nav">
      <p className="nav__brand">포트폴리오 백테스트 랩</p>
      <ul className="nav__list">
        {TABS.map((t) => (
          <li key={t.id} className="nav__item">
            <button
              type="button"
              className="tab"
              aria-current={tab === t.id ? 'page' : undefined}
              data-locked={t.locked}
              data-testid={`tab-${t.id}`}
              onClick={() => onSelect(t.id)}
            >
              {t.icon}
              <span className="tab__label">{t.label}</span>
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
