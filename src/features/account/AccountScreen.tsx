// The three account tabs. One screen owns the session check and shows, in turn: a short wait, the login screen, the
// gateway being unreachable, or the tab that was chosen. It is mounted only while an account tab is showing, so the
// lab never needs a login (docs/CONTRACT.md §8.12 W6). From 768 nothing but these tabs and the forecast's import reads
// the gateway; a phone also reads it on the other tabs for the warning line (src/phone/WarningLine.tsx).

import './account.css'
import { useEffect, type ReactNode } from 'react'
import type { Gateway, GatewayError } from '../../api/gateway'
import { SESSION_ENDED_TEXT } from '../../api/gatewaySession'
import { useFlight } from '../../phone/useFlight'
import { useHeardFlight } from '../../phone/useHeardFlight'
import { KnownHaltBox } from '../../phone/KnownHalt'
import { forgetWarnings, noteWarnings } from '../../phone/warnings'
import { labelOf, type AccountTabId } from '../../router/tabs'
import { HomeScreen } from './HomeScreen'
import { LoginScreen } from './LoginScreen'
import { LogScreen } from './LogScreen'
import { RebalanceScreen } from './RebalanceScreen'
import { SessionContext, useAccountSession, type Phase, type SessionValue } from './session'
import { ErrorBox, SlowRetry, Splash, StatusUnread } from './ui'
import { useReread } from './useReread'

/** `gateway` is the adapter the screens talk to; the app passes none and gets the HTTP one. */
export function AccountScreen({ tab, onOpenTab, gateway }: { tab: AccountTabId; onOpenTab(tab: AccountTabId): void; gateway?: Gateway }) {
  const { phase, check, value, reread } = useAccountSession(tab, gateway)
  // A halt sent from the phone's screens can be answered here: the phone was turned.
  useHeardFlight(reread, phase.kind === 'anon', value?.gateway)
  // What was read of a halt stays known through a connection that goes, as on the phone (useMenuSession.ts).
  const read = value && !value.unread ? value.status : null
  useEffect(() => {
    if (read) noteWarnings({ halted: read.halted })
  }, [read])
  useEffect(() => {
    if (phase.kind === 'anon') forgetWarnings()
  }, [phase.kind])
  // A return to the app and a tapped notification read the status again here; each screen reads its own data again. Nothing
  // was pressed on the screen, so a failed read keeps it (and what is typed in it) and says so.
  useReread(() => {
    if (phase.kind === 'error') check()
    else if (value) void value.refresh()
    // A first read still open may have been answered before the app went away (a halt made on the Mac meanwhile): the
    // new one counts, as on the phone.
    else if (phase.kind === 'checking') void reread()
  })
  // The home and the rebalance say a taken halt first, with the retry: this notice would stand above it.
  const { halt } = useFlight()
  const saysHalt = halt !== null && value?.status.halted === false && (tab === 'home' || tab === 'rebalance')
  return <AccountView tab={tab} onOpenTab={onOpenTab} phase={phase} check={check} value={value} header={value?.unread && !saysHalt ? <StatusUnread onRetry={() => void value.refresh()} /> : null} />
}

interface ViewProps {
  tab: AccountTabId
  onOpenTab(tab: AccountTabId): void
  phase: Phase
  check(): void
  value: SessionValue | null
  /** Drawn above every phase: the phone's menu button (it stays through a session change), and from 768 a status that was not read again. */
  header?: ReactNode
  /** Drawn for a signed-in session in place of the tab's screen (the phone's screens). */
  content?: ReactNode
  /** The phone's own screens for a phase with no session, and what its login screen says works without one. */
  screens?: { checking(retry: () => void): ReactNode; error(error: GatewayError, retry: () => void): ReactNode; open: string }
}

/** What the tab shows for a session phase; the phase itself comes from `useAccountSession`. */
export function AccountView({ tab, onOpenTab, phase, check, value, header, content, screens }: ViewProps) {
  return (
    <div className="acct" data-testid="account" data-tab={tab}>
      <div className="acct__in">
        {header}
        {phase.kind === 'checking' ? (
          screens ? (
            screens.checking(check)
          ) : (
            <>
              <KnownHaltBox />
              <Splash text="로그인 상태를 확인하는 중입니다." />
              <SlowRetry onRetry={check} />
            </>
          )
        ) : null}
        {phase.kind === 'anon' ? <LoginScreen onSignedIn={check} notice={phase.expired ? SESSION_ENDED_TEXT : ''} open={screens?.open} /> : null}
        {phase.kind === 'error' ? (
          screens ? (
            screens.error(phase.error, check)
          ) : (
            <>
              <h1 className="acct-h1">{labelOf(tab)}</h1>
              <KnownHaltBox />
              <ErrorBox error={phase.error} onRetry={check} />
            </>
          )
        ) : null}
        {value ? (
          <SessionContext.Provider value={value}>
            {content ?? (
              <>
                {tab === 'home' ? <HomeScreen onOpenTab={onOpenTab} /> : null}
                {tab === 'rebalance' ? <RebalanceScreen /> : null}
                {tab === 'log' ? <LogScreen /> : null}
              </>
            )}
          </SessionContext.Provider>
        ) : null}
      </div>
    </div>
  )
}
