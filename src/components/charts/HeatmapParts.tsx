// Small pieces shared by the heatmaps and the weights chart: the portfolio picker, a diverging legend, a width probe
// and the data-period notes. Kept apart from the chart files so each chart stays about its own picture.

import { useLayoutEffect, useState, type ReactNode } from 'react'
import type { BacktestResult } from '../../engine/types'
import type { ChartTheme } from '../../lib/theme'

/** Attach to the probe element. A callback ref, so a probe that mounts late (after a failed run) is still measured. */
export type WidthProbeRef = (element: HTMLDivElement | null) => void

/**
 * Width of the probe element, rounded to 8 px so a drag-resize does not redraw on every pixel. `null` until measured.
 * Put the probe inside the chart footer: it spans the same content width as the canvas.
 */
export function useElementWidth(): [WidthProbeRef, number | null] {
  const [element, setElement] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    if (!element) return
    const read = (): void => setWidth(Math.max(0, Math.round(element.getBoundingClientRect().width / 8) * 8))
    read()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(read)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element])
  return [setElement, width]
}

/** Zero-height element that `useElementWidth` measures. */
export function WidthProbe({ probe }: { probe: WidthProbeRef }) {
  return <div ref={probe} aria-hidden="true" style={{ height: 0, width: '100%' }} />
}

interface PickerProps {
  results: readonly BacktestResult[]
  activeId: string | null
  onSelect(portfolioId: string): void
  label?: string
}

/** Switches which portfolio a single-portfolio chart shows. Hidden when there is nothing to switch to. */
export function PortfolioPicker({ results, activeId, onSelect, label = '표시할 포트폴리오' }: PickerProps) {
  if (results.length < 2) return null
  return (
    <select className="select" style={{ width: 'auto', maxWidth: 200, minHeight: 28 }} aria-label={label} value={activeId ?? ''} onChange={(event) => onSelect(event.target.value)}>
      {results.map((r) => (
        <option key={r.portfolioId} value={r.portfolioId}>
          {r.portfolioName}
        </option>
      ))}
    </select>
  )
}

interface LegendProps {
  theme: ChartTheme
  /** Text under the left end, the middle and the right end. */
  left: string
  middle: string
  right: string
}

/** The colour scale as a bar: negative pole, neutral zero, positive pole. The numbers in the cells carry the values. */
export function DivergingLegend({ theme, left, middle, right }: LegendProps) {
  const { negative, mid, positive } = theme.diverging
  return (
    <div style={{ display: 'grid', gap: 4, maxWidth: 280 }}>
      <div aria-hidden="true" style={{ height: 8, borderRadius: 4, background: `linear-gradient(to right, ${negative}, ${mid}, ${positive})`, border: `1px solid ${theme.gridLine}` }} />
      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 'var(--text-xs)', color: 'var(--ink-3)', fontVariantNumeric: 'tabular-nums' }}>
        <span>{left}</span>
        <span>{middle}</span>
        <span>{right}</span>
      </div>
    </div>
  )
}

/** Warning messages that change how the period reads (the engine's own Korean text), shown under a chart. */
export function periodNotes(result: BacktestResult | null): string[] {
  if (!result) return []
  return result.warnings.filter((w) => w.code === 'actual_only_start' || w.code === 'zero_capital_days').map((w) => w.message)
}

export function ChartNote({ children }: { children: ReactNode }) {
  return <p style={{ margin: 0, fontSize: 'var(--text-xs)', color: 'var(--ink-3)' }}>{children}</p>
}
