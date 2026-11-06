// The three account tabs. One screen owns the session check and shows, in turn: a short wait, the login screen, the
// gateway being unreachable, or the tab that was chosen. It is mounted only while an account tab is showing, so the
// lab never talks to the gateway and never needs a login (docs/CONTRACT.md §8.12 W6).

import './account.css'
import { HomeScreen } from './HomeScreen'
import { LoginScreen } from './LoginScreen'
import { LogScreen } from './LogScreen'
import { RebalanceScreen } from './RebalanceScreen'
import { SessionContext, useAccountSession } from './session'
import { ErrorBox, Splash } from './ui'

export type AccountTab = 'home' | 'rebalance' | 'log'

export function AccountScreen({ tab, onOpenTab }: { tab: AccountTab; onOpenTab(tab: AccountTab): void }) {
  const { phase, check, value } = useAccountSession(tab)

  return (
    <div className="acct" data-testid="account" data-tab={tab}>
      <div className="acct__in">
        {phase.kind === 'checking' ? <Splash text="로그인 상태를 확인하는 중입니다." /> : null}
        {phase.kind === 'anon' ? <LoginScreen onSignedIn={check} /> : null}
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
