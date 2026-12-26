// The address, whole. Everything after `#` is parsed here (`routeFromHash`) and only this module listens for changes: a tab path (`#/rebalance`, which a push
// notification opens, docs/CONTRACT.md §8.13 N2), a shared-configuration link (`#config=...`), or both
// (`#/rebalance?config=...`). The router is the only listener of `hashchange`; it hands a share link to its caller and
// never drops the tab path because a link was handled.

import { useEffect, useRef } from 'react'
import { HASH_KEY } from '../state/config'
import { DEFAULT_TAB, PHONE_DEFAULT_TAB, TAB_IDS, type TabId } from './tabs'

export interface Route {
  /** The tab the path names, or null when it names none. */
  tab: TabId | null
  /** The share link as `#config=...` (what `decodeShareHash` reads), or null. */
  share: string | null
  /** True for the bare address, where the app starts (which tab that is depends on the width, `defaultTab`). */
  empty: boolean
}

const SHARE_KEY = HASH_KEY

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

/** The tab the page opens on: the one the address names, else `fallback`. A share link alone belongs to the lab. */
export function initialTab(fallback: TabId = DEFAULT_TAB): TabId {
  const route = routeFromHash(window.location.hash)
  return route.tab ?? (route.share !== null ? DEFAULT_TAB : fallback)
}

/** Writes a chosen tab into the address (the one place the shell does), so Back returns to the last tab. */
export function openTab(tab: TabId): void {
  if (window.location.hash !== hashForRoute(tab)) window.location.hash = hashForRoute(tab)
}

function replaceAddress(tab: TabId | null): void {
  try {
    history.replaceState(null, '', `${location.pathname}${location.search}${hashForRoute(tab)}`)
  } catch {
    // Some sandboxed frames refuse replaceState. The stale hash then only re-imports on reload.
  }
}

interface RouterHandlers {
  /** The address names a tab, or is the bare address (`defaultTab`). */
  onTab(tab: TabId): void
  /** The tab of the bare address right now; the lab when not given. */
  defaultTab?(): TabId
  /** The address carries a share link, to be applied by whoever owns the configuration. */
  onShare(hash: string): void
}

/**
 * Reads the address once now and on every `hashchange`. A share link, the one the page opened with included, goes to
 * `onShare` and is then dropped from the address, so saved state wins next visit; the tab path stays. The lab may not
 * be open yet when it arrives (its data is still being read, or another tab is showing): whoever owns the
 * configuration holds the link until the lab takes it.
 */
export function startRouter(handlers: RouterHandlers): () => void {
  let current: TabId | null = null
  const read = (): void => {
    const route = routeFromHash(location.hash)
    const bare = handlers.defaultTab?.() ?? DEFAULT_TAB
    // A link with no tab path leaves the screen where it is, so the address keeps naming that screen. A phone, where the
    // bare address is home and a configuration is not to be seen there, goes to the lab for it (#161).
    const forLab = route.share !== null && route.tab === null && bare === PHONE_DEFAULT_TAB
    if (route.share !== null) {
      handlers.onShare(route.share)
      const keep = route.tab ?? (forLab ? DEFAULT_TAB : current === bare ? null : current)
      replaceAddress(keep)
    }
    const tab = route.tab ?? (route.empty ? bare : forLab ? DEFAULT_TAB : null)
    if (tab !== null) {
      current = tab
      handlers.onTab(tab)
    }
  }
  read()
  window.addEventListener('hashchange', read)
  return () => window.removeEventListener('hashchange', read)
}

/** Starts the router for the life of the component. Handlers may change between renders. */
export function useRouter(handlers: RouterHandlers): void {
  const latest = useRef(handlers)
  latest.current = handlers
  useEffect(
    () => startRouter({ onTab: (t) => latest.current.onTab(t), onShare: (h) => latest.current.onShare(h), defaultTab: () => latest.current.defaultTab?.() ?? DEFAULT_TAB }),
    [],
  )
}
