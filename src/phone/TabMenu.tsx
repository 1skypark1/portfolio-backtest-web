// 내 메뉴 on the tabs that are not the account's (market, backtest, forecast), so that halting orders is one press away
// from any of them (#182). The home has its own in PhoneHome; this one reads the session for itself.

import { useEffect, useEffectEvent, useRef, useState } from 'react'
import type { GatewayError } from '../api/gateway'
import { focusIfLost } from '../components/focus'
import { useAccountSession } from '../features/account/session'
import type { TabId } from '../router/tabs'
import { MENU_CLOSED, PhoneMenu, type MenuState } from './PhoneMenu'
import { forgetWarnings, noteWarnings } from './warnings'

const ACCEPTED = { halt: '주문 정지', cancel: '목표 변경 취소' } as const

interface Props {
  tab: TabId
  onOpenTab(tab: 'log'): void
  onOpenSettings(): void
}

export function TabMenu({ tab, onOpenTab, onOpenSettings }: Props) {
  const { phase, value } = useAccountSession(tab, undefined, true)
  const [menu, setMenu] = useState<MenuState>(MENU_CLOSED)
  // What the gateway accepted here, with the failed read there already was when it did.
  const [accepted, setAccepted] = useState<{ what: keyof typeof ACCEPTED; before: GatewayError | null } | null>(null)
  const accept = (what: keyof typeof ACCEPTED): void => setAccepted({ what, before: value?.unread ?? null })

  // The menu shows the state it was opened on: read it again when it opens and when the app comes back to the front.
  const refresh = useEffectEvent(() => void value?.refresh())
  useEffect(() => {
    if (menu.menu) refresh()
  }, [menu.menu])
  useEffect(() => {
    const back = (): void => {
      if (document.visibilityState === 'visible') refresh()
    }
    document.addEventListener('visibilitychange', back)
    return () => document.removeEventListener('visibilitychange', back)
  }, [])

  // A session that ends takes the open sheets with it; what had the focus in them goes to the menu button.
  const signedIn = useRef(false)
  if (value) signedIn.current = true
  useEffect(() => {
    if (phase.kind !== 'anon') return
    setMenu(MENU_CLOSED)
    forgetWarnings()
    if (signedIn.current) focusIfLost('[data-testid="phone-menu-open"]')
  }, [phase.kind])

  const unconfirmed = accepted !== null && (phase.kind === 'error' || (Boolean(value?.unread) && value?.unread !== accepted.before))
  useEffect(() => {
    if (unconfirmed) setMenu(MENU_CLOSED)
  }, [unconfirmed])

  return (
    <>
      <PhoneMenu
        state={menu}
        onState={setMenu}
        value={value}
        onOpenLog={() => {
          setMenu(MENU_CLOSED)
          onOpenTab('log')
          requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="tab-home"]')?.focus())
        }}
        onOpenSettings={onOpenSettings}
        onHalted={() => {
          accept('halt')
          noteWarnings({ halted: true })
        }}
        onCancelled={() => accept('cancel')}
      />
      {unconfirmed ? (
        <p className="acct-notice phead__notice" role="status" data-testid={`${accepted.what}-accepted`}>
          {ACCEPTED[accepted.what]} 요청은 받아들여졌습니다. 상태를 다시 읽지 못했습니다.
        </p>
      ) : null}
    </>
  )
}
