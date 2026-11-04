// The width of the app container, in px. The layout itself is pure CSS (container queries in shell.css); this exists
// only so components can skip mounting what a narrow layout never shows. The breakpoints must match shell.css.

import { useEffect, useState, type RefObject } from 'react'

export const BREAKPOINTS = { tablet: 768, wide: 1024, desk: 1440 } as const

export function useAppWidth(ref: RefObject<HTMLElement | null>): number {
  const [width, setWidth] = useState(() => (typeof window === 'undefined' ? 1024 : window.innerWidth))
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width
      if (next !== undefined) setWidth(Math.round(next))
    })
    observer.observe(element)
    setWidth(Math.round(element.getBoundingClientRect().width))
    return () => observer.disconnect()
  }, [ref])
  return width
}
