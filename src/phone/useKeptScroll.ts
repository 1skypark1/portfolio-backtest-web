// Each phone tab comes back where it was left (#182): the home and the market are drawn again, and a hidden pane loses its
// place in some browsers. The place is set as soon as the screen is tall enough to hold it again.

import { useCallback, useEffect, useRef, useState, type RefCallback } from 'react'
import type { TabId } from '../router/tabs'

const SCROLLERS = '.acct, .plab__scroll, .pfut__scroll'
/** How long a screen that is still reading has to grow back. */
const PATIENCE_MS = 3000

export function useKeptScroll<T extends HTMLElement>(tab: TabId, phone: boolean): RefCallback<T> {
  const [view, setView] = useState<T | null>(null)
  const places = useRef(new Map<TabId, number>())
  // The place still to be brought back; 0 once it is, or once the reader has taken over.
  const wanted = useRef(0)

  // A tapped notification is about the card at the top of the home: the place kept there is not brought back.
  useEffect(() => {
    if (!view || !phone) return
    const told = (event: MessageEvent): void => {
      if ((event.data as { pbl?: unknown } | null)?.pbl !== 'notification') return
      places.current.delete('home')
      places.current.delete('rebalance')
      wanted.current = 0
      // The home that is up now; on another screen the address moves to it next, with no place kept.
      const home = view.querySelector<HTMLElement>(':scope > [data-testid="account"]:not([data-tab="log"])')
      if (home) home.scrollTop = 0
    }
    // Absent where the page is not a secure context.
    const worker = navigator.serviceWorker as ServiceWorkerContainer | undefined
    worker?.addEventListener('message', told)
    return () => worker?.removeEventListener('message', told)
  }, [phone, view])

  useEffect(() => {
    if (!view || !phone) return
    // The screen of this tab: the one scroller that is drawn (the others are in hidden panes).
    const scroller = (): HTMLElement | undefined => [...view.querySelectorAll<HTMLElement>(SCROLLERS)].find((node) => node.getClientRects().length > 0)
    wanted.current = places.current.get(tab) ?? 0
    // The home and the log share one scroller, so a screen with no place of its own starts at its top.
    if (wanted.current === 0) {
      const node = scroller()
      if (node) node.scrollTop = 0
    }
    const onScroll = (event: Event): void => {
      if (event.target === scroller() && wanted.current === 0) places.current.set(tab, (event.target as HTMLElement).scrollTop)
    }
    // A reader who does anything before the screen has grown back keeps their own place.
    const theirs = (): void => {
      wanted.current = 0
    }
    // The controls of a head are not in the content: the focus put on them after a change of screen moves nothing.
    const focused = (event: FocusEvent): void => {
      if (event.target instanceof Element && !event.target.closest('.phhead, .phead')) theirs()
    }
    let frame = 0
    const until = performance.now() + PATIENCE_MS
    const restore = (): void => {
      if (wanted.current === 0) return
      const node = scroller()
      if (node) node.scrollTop = wanted.current
      if (node && Math.abs(node.scrollTop - wanted.current) < 1) wanted.current = 0
      else if (performance.now() < until) frame = requestAnimationFrame(restore)
      else wanted.current = 0
    }
    view.addEventListener('scroll', onScroll, true)
    view.addEventListener('pointerdown', theirs, true)
    view.addEventListener('wheel', theirs, { capture: true, passive: true })
    view.addEventListener('focusin', focused)
    document.addEventListener('keydown', theirs, true)
    restore()
    return () => {
      cancelAnimationFrame(frame)
      view.removeEventListener('scroll', onScroll, true)
      view.removeEventListener('pointerdown', theirs, true)
      view.removeEventListener('wheel', theirs, true)
      view.removeEventListener('focusin', focused)
      document.removeEventListener('keydown', theirs, true)
    }
  }, [tab, phone, view])

  return useCallback((node: T | null) => setView(node), [])
}
