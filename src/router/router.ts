// The address, whole. Everything after `#` is read here and nowhere else: a tab path (`#/rebalance`, which a push
// notification opens, docs/CONTRACT.md §8.13 N2), a shared-configuration link (`#config=...`), or both
// (`#/rebalance?config=...`). The router is the only listener of `hashchange`; it hands a share link to its caller and
// never drops the tab path because a link was handled.

import { useEffect, useRef } from 'react'
import { TAB_IDS, type TabId } from './tabs'

export interface Route {
  /** The tab the path names, or null when it names none. */
  tab: TabId | null
  /** The share link as `#config=...` (what `decodeShareHash` reads), or null. */
  share: string | null
  /** True for the bare address, which is the lab, where the app starts. */
  empty: boolean
}

const SHARE_KEY = 'config='

export function routeFromHash(hash: string): Route {
  const body = hash.startsWith('#') ? hash.slice(1) : hash
  if (body === '') return { tab: null, share: null, empty: true }
  const cut = body.indexOf('?')
  const path = cut < 0 ? body : body.slice(0, cut)
  const query = cut < 0 ? '' : body.slice(cut + 1)
  const m = /^\/([a-z]+)\/?$/.exec(path)
  const tab = TAB_IDS.find((t) => t === m?.[1]) ?? null
  const shareBody = path.startsWith(SHARE_KEY) ? path : query.startsWith(SHARE_KEY) ? query : null
  return { tab, share: shareBody === null ? null : `#${shareBody}`, empty: false }
}

/** The address of a tab; no tab is the bare address. */
export const hashForRoute = (tab: TabId | null): string => (tab === null ? '' : `#/${tab}`)

function replaceAddress(tab: TabId | null): void {
  try {
    history.replaceState(null, '', `${location.pathname}${location.search}${hashForRoute(tab)}`)
  } catch {
    // Some sandboxed frames refuse replaceState. The stale hash then only re-imports on reload.
  }
}

interface RouterHandlers {
  /** The address names a tab, or is the bare address (the lab). */
  onTab(tab: TabId): void
  /** The address carries a share link, to be applied by whoever owns the configuration. */
  onShare(hash: string): void
}

/**
 * Reads the address once now and on every `hashchange`. A share link is applied by `onShare` and then dropped from the
 * address, so saved state wins next visit; the tab path stays. The share link the page opened with was already applied
 * by the store when it started, so at the start it is only dropped here, not applied twice.
 */
export function startRouter(handlers: RouterHandlers): () => void {
  const read = (apply: boolean): void => {
    const route = routeFromHash(location.hash)
    if (route.share !== null) {
      if (apply) handlers.onShare(route.share)
      replaceAddress(route.tab)
    }
    const tab = route.tab ?? (route.empty ? 'lab' : null)
    if (tab !== null) handlers.onTab(tab)
  }
  read(false)
  const follow = (): void => read(true)
  window.addEventListener('hashchange', follow)
  return () => window.removeEventListener('hashchange', follow)
}

/** Starts the router for the life of the component. Handlers may change between renders. */
export function useRouter(handlers: RouterHandlers): void {
  const latest = useRef(handlers)
  latest.current = handlers
  useEffect(() => startRouter({ onTab: (t) => latest.current.onTab(t), onShare: (h) => latest.current.onShare(h) }), [])
}
