// 내 메뉴 on the tabs that are not the account's (market, backtest, forecast), so that halting orders is one press away
// from any of them (#182). The home has its own in PhoneHome; both stand on useMenuSession.

import type { TabId } from '../router/tabs'
import { MENU_BUTTON, MENU_CLOSED, PhoneMenu } from './PhoneMenu'
import { useMenuSession } from './useMenuSession'

interface Props {
  tab: TabId
  onOpenTab(tab: 'home' | 'log'): void
}

export function TabMenu({ tab, onOpenTab }: Props) {
  // These screens have no retry of their own: the menu button leads to the one in the menu.
  const { phase, value, menu, setMenu, unavailable } = useMenuSession(tab, { keep: true, retry: MENU_BUTTON })

  return (
    <PhoneMenu
        state={menu}
        onState={setMenu}
        value={value}
        unavailable={unavailable}
        // The login is the home's.
        onLogin={phase.kind === 'anon' ? () => onOpenTab('home') : undefined}
        onOpenLog={() => {
          setMenu(MENU_CLOSED)
          onOpenTab('log')
          // The log's title, as when it is opened from the home.
          requestAnimationFrame(() => document.querySelector<HTMLElement>('.phead h1')?.focus())
        }}
      />
  )
}
