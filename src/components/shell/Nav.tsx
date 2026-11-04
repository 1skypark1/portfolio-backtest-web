// The four tabs of docs/design/screen-structure.md. Only the lab has data before M6, so the other three are drawn but
// locked: they can be chosen and say so, instead of vanishing and leaving the structure unreadable.

import type { ReactNode } from 'react'
import { GearIcon, HomeIcon, LabIcon, LogIcon, RebalanceIcon } from './icons'

export type TabId = 'home' | 'rebalance' | 'lab' | 'log'

export interface TabInfo {
  id: TabId
  label: string
  icon: ReactNode
  /** Without data until the account is connected (M6). */
  locked: boolean
}

export const TABS: readonly TabInfo[] = [
  { id: 'home', label: '홈', icon: <HomeIcon />, locked: true },
  { id: 'rebalance', label: '리밸런스', icon: <RebalanceIcon />, locked: true },
  { id: 'lab', label: '실험실', icon: <LabIcon />, locked: false },
  { id: 'log', label: '기록', icon: <LogIcon />, locked: true },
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
