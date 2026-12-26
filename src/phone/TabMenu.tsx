// 내 메뉴 on the tabs that are not the account's (market, backtest, forecast), so that halting orders is one press away
// from any of them (#182). The home has its own in PhoneHome; both stand on useMenuSession.

import type { TabId } from '../router/tabs'
import { MENU_BUTTON, MENU_CLOSED, PhoneMenu } from './PhoneMenu'
import { ACCEPTED, useMenuSession } from './useMenuSession'

interface Props {
  tab: TabId
  onOpenTab(tab: 'log'): void
  onOpenSettings(): void
}

export function TabMenu({ tab, onOpenTab, onOpenSettings }: Props) {
  // These screens have no retry of their own: the menu button leads to the one in the menu.
  const { value, menu, setMenu, notice, onHalted, onCancelled, unavailable } = useMenuSession(tab, { keep: true, retry: MENU_BUTTON })

  return (
    <>
      <PhoneMenu
        state={menu}
        onState={setMenu}
        value={value}
        unavailable={unavailable}
        onOpenLog={() => {
          setMenu(MENU_CLOSED)
          onOpenTab('log')
          requestAnimationFrame(() => document.querySelector<HTMLElement>('[data-testid="tab-home"]')?.focus())
        }}
        onOpenSettings={onOpenSettings}
        onHalted={onHalted}
        onCancelled={onCancelled}
      />
      {notice ? (
        <p className="acct-notice phead__notice" role="status" data-testid={`${notice}-accepted`}>
          {ACCEPTED[notice]} 요청은 받아들여졌습니다. 상태를 다시 읽지 못했습니다.
        </p>
      ) : null}
    </>
  )
}
