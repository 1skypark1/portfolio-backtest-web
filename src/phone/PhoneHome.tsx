// The home tab's screens on every width. From 768 it draws `AccountScreen` itself, so the screen is not built again when
// the address moves between the account tabs. On a phone the account tabs are two screens: the home (also what
// `#/rebalance`, the notification's address, opens) and the log, with 내 메뉴 over both.

import { useEffect, useRef, useState } from 'react'
import { AccountScreen, AccountView } from '../features/account/AccountScreen'
import { LogScreen } from '../features/account/LogScreen'
import { useSession } from '../features/account/session'
import { focusQuietly } from '../components/focus'
import type { AccountTabId } from '../router/tabs'
import { PhoneHomeView } from './PhoneHomeView'
import { MENU_BUTTON, MENU_CLOSED, PhoneMenu } from './PhoneMenu'
import { useFlight } from './useFlight'
import { useKept } from './useKept'
import { useMenuSession } from './useMenuSession'
import { noteWarnings } from './warnings'
import './home.css'

interface Props {
  tab: AccountTabId
  onOpenTab(tab: AccountTabId): void
  phone: boolean
}

export function PhoneHome({ phone, ...props }: Props) {
  if (!phone) return <AccountScreen tab={props.tab} onOpenTab={props.onOpenTab} />
  return <PhoneAccount {...props} />
}

function PhoneAccount({ tab, onOpenTab }: Omit<Props, 'phone'>) {
  const log = tab === 'log'
  // Counts the reads nothing was pressed for: the home reads again when it moves.
  const [round, setRound] = useState(0)
  // The home keeps its session through a failed read; the log screen shows the error, as it does from 768.
  const { phase, check, value, menu, setMenu, unavailable } = useMenuSession(tab, {
    keep: !log,
    retry: '[data-testid="retry"]',
    onReturn: () => setRound((n) => n + 1),
  })

  // Moving between the home and the log takes the focused control away: it goes to the log's title, or back to the menu
  // button.
  const wasLog = useRef(log)
  useEffect(() => {
    if (wasLog.current === log) return
    wasLog.current = log
    setMenu(MENU_CLOSED)
    requestAnimationFrame(() => focusQuietly(document.querySelector<HTMLElement>(log ? '.phead h1' : MENU_BUTTON)))
  }, [log, setMenu])

  const header = (
    <>
      <div className="phhead" data-signed={value !== null} data-log={log}>
        <PhoneMenu
          state={menu}
          onState={setMenu}
          value={value}
          unavailable={unavailable}
          onOpenLog={() => {
            setMenu(MENU_CLOSED)
            onOpenTab('log')
          }}
        />
      </div>
      {/* The home says this on its card; the log's ledger card and the menu would pass for current without it. */}
      {log && value?.unread ? (
        <p className="acct-notice phhead__notice" role="status" data-testid="status-unread">
          상태를 다시 읽지 못했습니다. 장부와 정지 상태는 마지막으로 읽은 값입니다.
        </p>
      ) : null}
    </>
  )

  return (
    <AccountView
      tab={tab}
      onOpenTab={onOpenTab}
      phase={phase}
      check={check}
      value={value}
      header={header}
      content={
        log ? <LogScreen phone /> : <Home round={`${tab}:${round}`} onOpenTarget={() => setMenu({ menu: false, sub: 'target' })} onOpenMenu={() => setMenu({ menu: true, sub: null })} />
      }
    />
  )
}

function Home({ round, onOpenTarget, onOpenMenu }: { round: string; onOpenTarget(): void; onOpenMenu(): void }) {
  const { status, unread, reading, gateway, refresh } = useSession()
  // Until a status read sent after an accepted cancel is in, the waiting change on the screen is from before it.
  const { cancel } = useFlight()
  const waiting = cancel ? null : status.targetPending
  const account = useKept(
    (signal, gw) => gw.getAccount(signal),
    round,
    (data) => noteWarnings({ stale: data.stale }),
  )
  const plan = useKept(
    (signal, gw) => gw.getPlansCurrent(signal),
    round,
    (data) => noteWarnings({ short: data?.state === 'PROPOSED' && !data.funded }),
  )
  return (
    <PhoneHomeView
      status={{ ...status, targetPending: waiting }}
      account={account.state}
      plan={plan.state}
      gateway={gateway}
      reload={{ account: account.reload, plan: plan.reload }}
      unread={{ status: unread, account: account.unread, plan: plan.unread }}
      reading={{ status: reading, account: account.reading, plan: plan.reading }}
      planReads={plan.reads}
      onRetry={() => {
        void refresh()
        account.reload()
        plan.reload()
      }}
      onOpenTarget={onOpenTarget}
      onOpenMenu={onOpenMenu}
    />
  )
}
