// 내 메뉴 on a phone (#159). Until it exists: the log screen as it is, and a row of links on the account screens to the
// screens that have no tab any more (리밸런스, 기록) and to the settings. 로그아웃 stays on the home screen.

import { AccountScreen } from '../features/account/AccountScreen'
import type { AccountTabId } from '../router/tabs'
import './menu.css'
import './subbar.css'

export function PhoneMenu({ onOpenTab }: { onOpenTab(tab: AccountTabId): void }) {
  return <AccountScreen tab="log" onOpenTab={onOpenTab} />
}

const LINKS: readonly { id: AccountTabId; label: string }[] = [
  { id: 'home', label: '홈' },
  { id: 'rebalance', label: '리밸런스' },
  { id: 'log', label: '기록' },
]

export function PhoneMenuBar({ tab, onOpenTab, onOpenSettings }: { tab: AccountTabId; onOpenTab(tab: AccountTabId): void; onOpenSettings(): void }) {
  return (
    <div className="psub" role="group" aria-label="계좌 메뉴" data-testid="phone-menu-bar">
      {LINKS.map((l) => (
        <button key={l.id} type="button" className="psub__btn" aria-current={tab === l.id ? 'page' : undefined} data-testid={`phone-menu-${l.id}`} onClick={() => onOpenTab(l.id)}>
          {l.label}
        </button>
      ))}
      <button type="button" className="psub__btn" data-testid="phone-menu-settings" onClick={onOpenSettings}>
        설정
      </button>
    </div>
  )
}
