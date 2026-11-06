// The address of a tab: `#/home`, `#/market`, `#/rebalance`, `#/lab`, `#/log`. A notification opens `/#/rebalance` or `/#/home`
// (docs/CONTRACT.md §8.13 N2), so the shell reads the address when it starts and when it changes.

export const TAB_IDS = ['home', 'market', 'rebalance', 'lab', 'log'] as const
export type RouteTab = (typeof TAB_IDS)[number]

export function tabFromHash(hash: string): RouteTab | null {
  const m = /^#\/([a-z]+)\/?$/.exec(hash)
  const id = m?.[1]
  return TAB_IDS.find((t) => t === id) ?? null
}

export const hashForTab = (tab: RouteTab): string => `#/${tab}`
