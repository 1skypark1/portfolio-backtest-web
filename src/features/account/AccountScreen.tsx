// The three account tabs. One screen owns the session check and shows, in turn: a short wait, the login screen, the
// gateway being unreachable, or the tab that was chosen. It is mounted only while an account tab is showing, so the
// lab never talks to the gateway and never needs a login (docs/CONTRACT.md §8.12 W6).

import './account.css'
import type { Gateway } from '../../api/gateway'
import { SESSION_ENDED_TEXT } from '../../api/gatewaySession'
import type { AccountTabId } from '../../router/tabs'
import { HomeScreen } from './HomeScreen'
import { LoginScreen } from './LoginScreen'
import { LogScreen } from './LogScreen'
import { RebalanceScreen } from './RebalanceScreen'
import { SessionContext, useAccountSession, type Phase, type SessionValue } from './session'
import { ErrorBox, Splash } from './ui'

/** The tabs this screen shows; the list of them is src/router/tabs.ts. */
export type AccountTab = AccountTabId

/** `gateway` is the adapter the screens talk to; the app passes none and gets the HTTP one. */
export function AccountScreen({ tab, onOpenTab, gateway }: { tab: AccountTab; onOpenTab(tab: AccountTab): void; gateway?: Gateway }) {
  const { phase, check, value } = useAccountSession(tab, gateway)
  return <AccountView tab={tab} onOpenTab={onOpenTab} phase={phase} check={check} value={value} />
}

/** What the tab shows for a session phase; the phase itself comes from `useAccountSession`. */
export function AccountView({ tab, onOpenTab, phase, check, value }: { tab: AccountTab; onOpenTab(tab: AccountTab): void; phase: Phase; check(): void; value: SessionValue | null }) {
  return (
    <div className="acct" data-testid="account" data-tab={tab}>
      <div className="acct__in">
        {phase.kind === 'checking' ? <Splash text="로그인 상태를 확인하는 중입니다." /> : null}
        {phase.kind === 'anon' ? <LoginScreen onSignedIn={check} notice={phase.expired ? SESSION_ENDED_TEXT : ''} /> : null}
        {phase.kind === 'error' ? (
          <>
            <h1 className="acct-h1">계좌</h1>
            <ErrorBox error={phase.error} onRetry={check} />
          </>
        ) : null}
        {value ? (
          <SessionContext.Provider value={value}>
            {tab === 'home' ? <HomeScreen onOpenTab={onOpenTab} /> : null}
            {tab === 'rebalance' ? <RebalanceScreen /> : null}
            {tab === 'log' ? <LogScreen /> : null}
          </SessionContext.Provider>
        ) : null}
      </div>
    </div>
  )
}
