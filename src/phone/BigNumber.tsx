// The one large figure a phone screen leads with, with a short name before it and a short note after it.
//
//   <BigNumber label="평가액" value="$12,345.67" note="₩17,000,000" />

import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import './parts.css'

/** `hideLabel` and `hideNote` keep a line for a screen reader where the screen already says it another way. */
export function BigNumber({ label, value, note, testId, hideLabel, hideNote }: { label?: ReactNode; value: ReactNode; note?: ReactNode; testId?: string; hideLabel?: boolean; hideNote?: boolean }) {
  // A figure too wide for its line at 40px is set at 28px instead (docs/design/phone.md). Measured when the value or
  // the line width changes, with a single observer kept for the lifetime of the node.
  const figure = useRef<HTMLParagraphElement>(null)
  const fit = (): void => {
    const node = figure.current
    if (!node) return
    delete node.dataset.small
    if (node.clientWidth === 0) return
    node.dataset.small = 'false'
    node.dataset.small = String(node.scrollWidth > node.clientWidth + 1)
  }
  useLayoutEffect(() => {
    fit()
  }, [value])
  useEffect(() => {
    const node = figure.current
    if (!node || typeof ResizeObserver === 'undefined') return
    let width = node.clientWidth
    const observer = new ResizeObserver(() => {
      if (node.clientWidth === width) return
      width = node.clientWidth
      fit()
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  return (
    <div className="pbig" data-testid={testId}>
      {label ? <p className={hideLabel ? 'pbig__label visually-hidden' : 'pbig__label'}>{label}</p> : null}
      <p ref={figure} className="pbig__value">{value}</p>
      {note ? <p className={hideNote ? 'pbig__note visually-hidden' : 'pbig__note'}>{note}</p> : null}
    </div>
  )
}
