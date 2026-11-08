// The one list of tabs, in navigation order (docs/design/screen-structure.md, 시장 between home and rebalance). The
// navigation draws it, the router reads it, and a test checks that the service worker's links name tabs from it.
// All are open: the lab and the market need no login, home, rebalance and log show the account (src/features/account)
// after a passkey login. `locked` stays for a tab that has nothing to show yet; none is locked since M6b.

export const TAB_DEFS = [
  { id: 'home', label: '홈', locked: false },
  { id: 'market', label: '시장', locked: false },
  { id: 'rebalance', label: '리밸런스', locked: false },
  { id: 'lab', label: '실험실', locked: false },
  { id: 'log', label: '기록', locked: false },
] as const

export type TabId = (typeof TAB_DEFS)[number]['id']
/** Where the app starts: the bare address. */
export const DEFAULT_TAB: TabId = 'lab'
export const TAB_IDS: readonly TabId[] = TAB_DEFS.map((t) => t.id)
