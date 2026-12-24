// The one list of tabs, in navigation order (docs/design/screen-structure.md, 시장 between home and rebalance). The
// navigation draws it, the router reads it, and a test checks that the service worker's links name tabs from it.
// All are open: the lab, the forecast and the market need no login, home, rebalance and log show the account (src/features/account)
// after a passkey login. `locked` stays for a tab that has nothing to show yet; none is locked since M6b.
// `kind` says which module owns a tab. Whether a tab is an account tab is read from here (`isAccountTab`), never decided
// again by the shell or the account screen; the lab and the market are told apart by their ids, each with its own gate.

export const TAB_DEFS = [
  { id: 'home', label: '홈', locked: false, kind: 'account' },
  { id: 'market', label: '시장', locked: false, kind: 'market' },
  { id: 'rebalance', label: '리밸런스', locked: false, kind: 'account' },
  { id: 'lab', label: '실험실', locked: false, kind: 'lab' },
  { id: 'forecast', label: '전망', locked: false, kind: 'forecast' },
  { id: 'log', label: '기록', locked: false, kind: 'account' },
] as const

export type TabId = (typeof TAB_DEFS)[number]['id']
type DefOf<K> = Extract<(typeof TAB_DEFS)[number], { kind: K }>
/** The tabs the account screens own (they need the gateway session). */
export type AccountTabId = DefOf<'account'>['id']
/** Where the app starts: the bare address. */
export const DEFAULT_TAB: TabId = 'lab'
export const TAB_IDS: readonly TabId[] = TAB_DEFS.map((t) => t.id)
export const ACCOUNT_TAB_IDS: readonly AccountTabId[] = TAB_DEFS.filter((t): t is DefOf<'account'> => t.kind === 'account').map((t) => t.id)
export const isAccountTab = (tab: TabId): tab is AccountTabId => (ACCOUNT_TAB_IDS as readonly TabId[]).includes(tab)
