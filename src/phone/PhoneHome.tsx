// The home tab's screens on every width. From 768 it draws `AccountScreen` itself, so the screen is not built again when
// the address moves between the account tabs. On a phone the account tabs are two screens: the home (also what
// `#/rebalance`, the notification's address, opens) and the log, with 내 메뉴 over both.

import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { AccountScreen, AccountView } from '../features/account/AccountScreen'
import type { GatewayError } from '../api/gateway'
import { LogScreen } from '../features/account/LogScreen'
import { useAccountSession, useSession } from '../features/account/session'
import type { AccountTabId } from '../router/tabs'
import { focusIfLost } from './focus'
import { PhoneHomeView } from './PhoneHomeView'
import { MENU_CLOSED, PhoneMenu, type MenuState } from './PhoneMenu'
import { useKept } from './useKept'
import { forgetWarnings, noteWarnings } from './warnings'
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
  const log = tab === 'log'
  // The home keeps its session through a failed read; the log screen shows the error, as it does from 768.
  const { phase, check, value } = useAccountSession(tab, undefined, !log)
  const [menu, setMenu] = useState<MenuState>(MENU_CLOSED)
  // Counts the reads nothing was pressed for: the home reads again when it moves.
  const [round, setRound] = useState(0)
  // A halt the gateway accepted here, with the failed read there already was when it did (none as a rule).
  const [accepted, setAccepted] = useState<{ before: GatewayError | null } | null>(null)

  // The app came back to the front, or a notification was tapped (public/sw.js says so: the address may not change).
  const again = useEffectEvent(() => {
    if (!value || log) return
    void value.refresh()
    setRound((n) => n + 1)
  })
  useEffect(() => {
    const back = (): void => {
      if (document.visibilityState === 'visible') again()
    }
    const told = (event: MessageEvent): void => {
      if ((event.data as { pbl?: unknown } | null)?.pbl === 'notification') again()
    }
    const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined
    document.addEventListener('visibilitychange', back)
    worker?.addEventListener('message', told)
    return () => {
      document.removeEventListener('visibilitychange', back)
      worker?.removeEventListener('message', told)
    }
  }, [])

  // Moving between the home and the log takes the focused control away: it goes to the way back.
  const wasLog = useRef(log)
  useEffect(() => {
    if (wasLog.current === log) return
    wasLog.current = log
    setMenu(MENU_CLOSED)
    requestAnimationFrame(() => document.querySelector<HTMLElement>(log ? '[data-testid="log-back"]' : '[data-testid="phone-menu-open"]')?.focus())
  }, [log])

  // A session that ends takes the open sheets and the known warnings with it.
  useEffect(() => {
    if (phase.kind !== 'anon') return
    setMenu(MENU_CLOSED)
    forgetWarnings()
    focusIfLost('[data-testid="phone-menu-open"]')
  }, [phase.kind])

  // Down: the screens gave way to the error, or an accepted halt cannot be confirmed. The menu must not cover the retry.
  const unconfirmed = accepted !== null && Boolean(value?.unread) && value?.unread !== accepted.before
  const down = phase.kind === 'error' || unconfirmed
  const [shownDown, setShownDown] = useState(down)
  if (down !== shownDown) {
    setShownDown(down)
    if (down) setMenu(MENU_CLOSED)
  }
  // The retry takes the focus where the screens it replaces had it. On a first open that fails nothing had it.
  const cameDown = useRef(false)
  const signedIn = useRef(false)
  if (value) signedIn.current = true
  useEffect(() => {
    if (!down) return
    if (signedIn.current || cameDown.current) focusIfLost('[data-testid="retry"]')
    cameDown.current = true
  }, [down])

  // A status that was read says whether orders are halted.
  const read = value && !value.unread ? value.status : null
  useEffect(() => {
    if (!read) return
    noteWarnings({ halted: read.halted })
    setAccepted(null)
    if (!cameDown.current) return
    cameDown.current = false
    focusIfLost('[data-testid="phone-menu-open"]')
  }, [read])

  const header = (
    <>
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
          onHalted={() => {
            setAccepted({ before: value?.unread ?? null })
            noteWarnings({ halted: true })
          }}
        />
      </div>
      {accepted && (phase.kind !== 'authed' || unconfirmed) ? (
        <p className="acct-notice phhead__notice" role="status" data-testid="halt-accepted">
          주문 정지 요청은 받아들여졌습니다. 상태를 다시 읽지 못했습니다.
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
        log ? <LogScreen /> : <Home round={`${tab}:${round}`} onOpenTarget={() => setMenu({ menu: false, sub: 'target' })} onOpenMenu={() => setMenu({ menu: true, sub: null })} />
      }
    />
  )
}

function Home({ round, onOpenTarget, onOpenMenu }: { round: string; onOpenTarget(): void; onOpenMenu(): void }) {
  const { status, unread, gateway, refresh } = useSession()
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
      status={status}
      account={account.state}
      plan={plan.state}
      gateway={gateway}
      reload={{ account: account.reload, plan: plan.reload }}
      unread={{ status: unread, account: account.unread, plan: plan.unread }}
      reading={account.reading || plan.reading}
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
