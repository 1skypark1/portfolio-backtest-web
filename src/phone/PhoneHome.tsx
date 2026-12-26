// The home tab's screens on every width. From 768 it draws `AccountScreen` itself, so the screen is not built again when
// the address moves between the account tabs. On a phone the account tabs are two screens: the home (also what
// `#/rebalance`, the notification's address, opens) and the log, with 내 메뉴 over both.

import { useEffect, useRef, useState } from 'react'
import { AccountScreen, AccountView } from '../features/account/AccountScreen'
import { LogScreen } from '../features/account/LogScreen'
import { useAccountSession, useSession } from '../features/account/session'
import { useResource } from '../features/account/useResource'
import type { AccountTabId } from '../router/tabs'
import { focusIfLost } from './focus'
import { PhoneHomeView } from './PhoneHomeView'
import { MENU_CLOSED, PhoneMenu, type MenuState } from './PhoneMenu'
import './home.css'

interface Props {
  tab: AccountTabId
  onOpenTab(tab: AccountTabId): void
  onOpenSettings(): void
  phone: boolean
}

export function PhoneHome({ phone, ...props }: Props) {
  if (!phone) return <AccountScreen tab={props.tab} onOpenTab={props.onOpenTab} />
  return <PhoneAccount {...props} />
}

function PhoneAccount({ tab, onOpenTab, onOpenSettings }: Omit<Props, 'phone'>) {
  const { phase, check, value } = useAccountSession(tab)
  const [menu, setMenu] = useState<MenuState>(MENU_CLOSED)
  const log = tab === 'log'

  // Moving between the home and the log takes the focused control away: it goes to the way back.
  const wasLog = useRef(log)
  useEffect(() => {
    if (wasLog.current === log) return
    wasLog.current = log
    setMenu(MENU_CLOSED)
    requestAnimationFrame(() => document.querySelector<HTMLElement>(log ? '[data-testid="log-back"]' : '[data-testid="phone-menu-open"]')?.focus())
  }, [log])

  // A session that ends takes the open sheets with it.
  useEffect(() => {
    if (phase.kind !== 'anon') return
    setMenu(MENU_CLOSED)
    focusIfLost('[data-testid="phone-menu-open"]')
  }, [phase.kind])

  const header = (
    <div className="phhead" data-signed={value !== null} data-log={log}>
      {log && value ? (
        <button type="button" className="phhead__back" data-testid="log-back" onClick={() => onOpenTab('home')}>
          <span aria-hidden="true">‹</span> 홈
        </button>
      ) : null}
      <PhoneMenu
        state={menu}
        onState={setMenu}
        value={value}
        onOpenLog={() => {
          setMenu(MENU_CLOSED)
          onOpenTab('log')
        }}
        onOpenSettings={onOpenSettings}
      />
    </div>
  )

  return (
    <AccountView
      tab={tab}
      onOpenTab={onOpenTab}
      phase={phase}
      check={check}
      value={value}
      header={header}
      content={log ? <LogScreen /> : <Home onOpenTarget={() => setMenu({ menu: false, sub: 'target' })} onOpenMenu={() => setMenu({ menu: true, sub: null })} />}
    />
  )
}

function Home({ onOpenTarget, onOpenMenu }: { onOpenTarget(): void; onOpenMenu(): void }) {
  const { status, gateway } = useSession()
  const account = useResource((signal, gw) => gw.getAccount(signal), [])
  const plan = useResource((signal, gw) => gw.getPlansCurrent(signal), [])
  return <PhoneHomeView status={status} account={account.state} plan={plan.state} gateway={gateway} reload={{ account: account.reload, plan: plan.reload }} onOpenTarget={onOpenTarget} onOpenMenu={onOpenMenu} />
}
