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

  useEffect(() => {
    if (!view || !phone) return
    // The screen of this tab: the one scroller that is drawn (the others are in hidden panes).
    const scroller = (): HTMLElement | undefined => [...view.querySelectorAll<HTMLElement>(SCROLLERS)].find((node) => node.getClientRects().length > 0)
    let wanted = places.current.get(tab) ?? 0
    const onScroll = (event: Event): void => {
      if (event.target === scroller() && wanted === 0) places.current.set(tab, (event.target as HTMLElement).scrollTop)
    }
    // A reader who touches the screen before it has grown back keeps their own place.
    const theirs = (): void => {
      wanted = 0
    }
    let frame = 0
    const until = performance.now() + PATIENCE_MS
    const restore = (): void => {
      if (wanted === 0) return
      const node = scroller()
      if (node) node.scrollTop = wanted
      if (node && Math.abs(node.scrollTop - wanted) < 1) wanted = 0
      else if (performance.now() < until) frame = requestAnimationFrame(restore)
      else wanted = 0
    }
    view.addEventListener('scroll', onScroll, true)
    view.addEventListener('pointerdown', theirs, true)
    view.addEventListener('wheel', theirs, { capture: true, passive: true })
    restore()
    return () => {
      cancelAnimationFrame(frame)
      view.removeEventListener('scroll', onScroll, true)
      view.removeEventListener('pointerdown', theirs, true)
      view.removeEventListener('wheel', theirs, true)
    }
  }, [tab, phone, view])

  return useCallback((node: T | null) => setView(node), [])
}
