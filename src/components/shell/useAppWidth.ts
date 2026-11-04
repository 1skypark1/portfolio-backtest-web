// The width of the app container, in px (not rounded, so it agrees with the container queries at 1023.5). The layout itself is pure CSS (container queries in shell.css); this exists
// only so components can skip mounting what a narrow layout never shows. The breakpoints must match shell.css.

import { useCallback, useEffect, useState, type RefCallback } from 'react'

export const BREAKPOINTS = { tablet: 768, wide: 1024, desk: 1440 } as const

/**
 * Returns the width and a callback ref for the element to measure. A callback ref (kept in state) rather than a
 * RefObject so that an element mounted later, or replaced by another one, is still observed: reading `ref.current`
 * once in an effect misses an element that is not there yet at that moment.
 */
export function useAppWidth<T extends HTMLElement = HTMLElement>(): [number, RefCallback<T>] {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 1024 : window.innerWidth))
  const [element, setElement] = useState<T | null>(null)
  const ref = useCallback((node: T | null) => setElement(node), [])
  useEffect(() => {
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width
      if (next !== undefined) setWidth(next)
    })
    observer.observe(element)
    setWidth(element.getBoundingClientRect().width)
    return () => observer.disconnect()
  }, [element])
  return [width, ref]
}
