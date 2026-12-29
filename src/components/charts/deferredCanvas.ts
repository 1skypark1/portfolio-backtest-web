// Whether a chart waits to draw until its place is near the screen. Only the canvas waits: the title, the "?", the controls
// and the table are there from the start, for the keyboard, a screen reader and a search of the page.

import { createContext, useContext, useEffect, useState, type RefObject } from 'react'

export const DeferredCanvas = createContext(false)

/** False until `host` first comes within 400px of the screen. Always true outside a deferring parent. */
export function useNearScreen(host: RefObject<Element | null>, mounted: boolean): boolean {
  const deferred = useContext(DeferredCanvas)
  const [near, setNear] = useState(!deferred || typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    const element = host.current
    if (near || !element) return
    const observer = new IntersectionObserver((entries) => entries.some((e) => e.isIntersecting) && setNear(true), { rootMargin: '400px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [near, host, mounted])
  return near
}
