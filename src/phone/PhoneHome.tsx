// The home tab's screens on every width. From 768 it draws `AccountScreen` itself, so the screen is not built again when
// the address moves between the account tabs. On a phone the account tabs are two screens: the home (also what
// `#/rebalance`, the notification's address, opens) and the log, with 내 메뉴 over both.

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { AccountScreen, AccountView } from '../features/account/AccountScreen'
import { LogScreen } from '../features/account/LogScreen'
import { useSession } from '../features/account/session'
import { SlowRetry } from '../features/account/ui'
import type { AccountTabId } from '../router/tabs'
import { checkCodeOf } from '../features/account/blocked'
import { PhoneHomeView } from './PhoneHomeView'
import { PlainScreen, ReadFailure } from './PhoneHomeError'
import { forecastHeld, openTabsText, subscribeForecastHeld, type Held } from './openTabs'
import { MENU_BUTTON, MENU_CLOSED, PhoneMenu } from './PhoneMenu'
import { KnownHaltCard } from './KnownHalt'
import { waitingChange } from './flight'
import { useFlight } from './useFlight'
import { useKept } from './useKept'
import { useMenuSession } from './useMenuSession'
import { noteWarnings } from './warnings'
import './home.css'

interface Props {
  tab: AccountTabId
  onOpenTab(tab: AccountTabId): void
  phone: boolean
  /** The data the other tabs hold. */
  held: Omit<Held, 'forecast'>
}

export function PhoneHome({ phone, held, ...props }: Props) {
  if (!phone) return <AccountScreen tab={props.tab} onOpenTab={props.onOpenTab} />
  return <PhoneAccount {...props} held={held} />
}

function PhoneAccount({ tab, onOpenTab, held }: Omit<Props, 'phone'>) {
  const log = tab === 'log'
  const forecast = useSyncExternalStore(subscribeForecastHeld, forecastHeld, forecastHeld)
  const openText = openTabsText({ ...held, forecast })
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
    requestAnimationFrame(() => document.querySelector<HTMLElement>(log ? '.phead h1' : MENU_BUTTON)?.focus())
  }, [log, setMenu])

  const header = (
    <>
      <div className="phhead" data-signed={value !== null} data-log={log}>
        <PhoneMenu
          state={menu}
          onState={setMenu}
          value={value}
          unavailable={unavailable}
          // The login screen stands behind the menu on every one of the account's tabs.
          onLogin={phase.kind === 'anon' ? () => {} : undefined}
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
      screens={{
        checking: (retry) => (
          <PlainScreen title={log ? '기록' : '홈'}>
            {/* The log has the warning line above it, which says it. */}
            {log ? null : <KnownHaltCard />}
            <div className="pcard">
              <p className="acct-muted" role="status">
                로그인 상태를 확인하는 중입니다.
              </p>
              <SlowRetry onRetry={retry} />
            </div>
          </PlainScreen>
        ),
        error: (error, retry) => (
          <PlainScreen title={log ? '기록' : '홈'}>
            {log ? null : <KnownHaltCard />}
            <div className="pcard pcard--warn">
              <ReadFailure error={error} failed="status" onRetry={retry} glyph />
            </div>
            {openText ? <p className="phome__open">{openText}</p> : null}
          </PlainScreen>
        ),
        // The forecast's saved plan needs the login too.
        open: '시장과 백테스트는 로그인 없이도 볼 수 있습니다.',
      }}
      content={
        log ? <LogScreen phone /> : <Home round={`${tab}:${round}`} openText={openText} onOpenTarget={() => setMenu({ menu: false, sub: 'target' })} onOpenMenu={() => setMenu({ menu: true, sub: null })} />
      }
    />
  )
}

function Home({ round, openText, onOpenTarget, onOpenMenu }: { round: string; openText: string | null; onOpenTarget(): void; onOpenMenu(): void }) {
  const { status, unread, reading, gateway, refresh } = useSession()
  // The same judgment as on the other screens (flight.ts); this one reads no target that would name the change.
  const waits = waitingChange(useFlight(), status, null)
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
  // Why there is no plan is in the last check's log row (#190).
  const check = useKept((signal, gw) => gw.getLog({ kind: 'CHECK' }, signal), round)
  return (
    <PhoneHomeView
      status={{ ...status, targetPending: waits && { effectiveAt: waits.from } }}
      account={account.state}
      plan={plan.state}
      checkCode={check.state.status === 'ready' && !check.unread ? checkCodeOf(check.state.data) : null}
      gateway={gateway}
      reload={{ account: account.reload, plan: plan.reload }}
      unread={{ status: unread, account: account.unread, plan: plan.unread }}
      reading={{ status: reading, account: account.reading, plan: plan.reading }}
      planReads={plan.reads}
      onRetry={() => {
        void refresh()
        account.reload()
        plan.reload()
        check.reload()
      }}
      openText={openText}
      onOpenTarget={onOpenTarget}
      onOpenMenu={onOpenMenu}
    />
  )
}
