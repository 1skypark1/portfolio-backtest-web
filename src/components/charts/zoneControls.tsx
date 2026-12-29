// Shared UI pieces for the growth and drawdown charts: zoom state with period shortcuts, the zone list under the chart,
// and a narrow-screen flag. The pure logic lives in dataZones.ts.

import { Day } from '../Day'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { dateToUtc } from './chartBase'
import { allActual, isZoomed, PERIOD_SHORTCUTS, parseZoomEvent, replacedSummary, resolveShortcut, retainZoomRange, ZONE_OPACITY, zoneRows, zonesForRuns, type DataZone, type ReplacedSummary, type ZoomRange } from './dataZones'
import { Segmented } from '../controls'
import type { BacktestResult, Dataset } from '../../engine/types'
import type { Manifest } from '../../data/types'
import type { ChartTheme } from '../../lib/theme'

export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches)
  useEffect(() => {
    const list = window.matchMedia(query)
    const update = (): void => setMatches(list.matches)
    update()
    list.addEventListener('change', update)
    return () => list.removeEventListener('change', update)
  }, [query])
  return matches
}

/** Whether the values of these runs lean on anything but real product history, for charts that carry no shading. */
export function useReplacedSummary(runs: readonly BacktestResult[], dataset: Dataset, manifest: Manifest): ReplacedSummary | null {
  return useMemo(
    () => replacedSummary(zonesForRuns(runs, (id) => dataset.assets[id]?.segments, dataset), (id) => manifest.assets[id]?.ticker ?? id),
    [runs, dataset, manifest],
  )
}

export function ReplacedNote({ summary }: { summary: ReplacedSummary }) {
  return (
    <p className="note" data-testid="replaced-note">
      {summary.start} ~ {summary.end} 값에는 실제 상품 실적이 아닌 구간이 들어 있습니다: {summary.items.join(', ')}.
    </p>
  )
}

/** A phone-width chart: no in-plot labels, no end labels. */
export const NARROW_QUERY = '(max-width: 640px)'
/** A touch screen: no Ctrl key and no wheel to describe. */
export const COARSE_POINTER_QUERY = '(pointer: coarse)'

type ShortcutId = 'all' | (typeof PERIOD_SHORTCUTS)[number]['id']

export interface ChartZoom {
  /** The zoom to put in the dataZoom options when the chart is rebuilt. Null leaves the full range. */
  read(): ZoomRange | null
  /** Changes with each shortcut press: list it in the option memo's dependencies. */
  version: number
  /**
   * Where the reader's zoom came to rest, 150 ms after the last drag event. List it in the option memo's dependencies
   * and fit the value axis to it: the axis cannot refit a log scale on its own, and doing it per drag event is too costly.
   */
  settled: ZoomRange | null
  /** Pass to `ChartFrame.onEvents`. Remembers where the reader dragged, without re-rendering on every move. */
  onEvents: Record<string, (params: unknown) => void>
  shortcuts: { id: ShortcutId; label: string }[]
  active: ShortcutId | null
  apply(id: ShortcutId): void
  /** Whether the chart shows less than its whole range, as of where the zoom last came to rest. */
  zoomed: boolean
  /** Back to the full range: the same path as the 전체 shortcut. */
  reset(): void
}

/**
 * Zoom position kept outside React state so a drag does not rebuild the chart option, yet survives the rebuilds that a
 * log/linear toggle or a theme change cause. A changed backtest period starts at the full range, while a refresh
 * of the same market series keeps the selected dates where the new data still covers them.
 */
export function useChartZoom(dates: readonly string[], { keepZoomOnRefresh = false } = {}): ChartZoom {
  const first = dates[0] ?? ''
  const last = dates[dates.length - 1] ?? ''
  const range = useRef<ZoomRange | null>(null)
  const [version, setVersion] = useState(0)
  const [settled, setSettled] = useState<ZoomRange | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const [active, setActive] = useState<ShortcutId | null>('all')
  const [seen, setSeen] = useState({ first, last })
  if (first !== seen.first || last !== seen.last) {
    setSeen({ first, last })
    const previousExtent = seen.first ? [seen.first, seen.last] : []
    const next = keepZoomOnRefresh ? retainZoomRange(previousExtent, dates, range.current) : null
    range.current = next
    clearTimeout(timer.current)
    setSettled(next)
    if (!next) setActive('all')
    else if (active && !PERIOD_SHORTCUTS.some((shortcut) => shortcut.id === active && resolveShortcut(shortcut, first, last))) setActive(null)
  }

  const shortcuts = useMemo(() => {
    const available = PERIOD_SHORTCUTS.filter((s) => first !== '' && resolveShortcut(s, first, last) !== null)
    return [{ id: 'all' as ShortcutId, label: '전체' }, ...available.map((s) => ({ id: s.id as ShortcutId, label: s.label }))]
  }, [first, last])

  const apply = useCallback(
    (id: ShortcutId): void => {
      const shortcut = PERIOD_SHORTCUTS.find((s) => s.id === id)
      const clipped = shortcut && first !== '' ? resolveShortcut(shortcut, first, last) : null
      range.current = clipped ? { startValue: dateToUtc(clipped.from), endValue: dateToUtc(clipped.to) } : null
      clearTimeout(timer.current)
      setSettled(range.current)
      setActive(clipped ? id : 'all')
      setVersion((v) => v + 1)
    },
    [first, last],
  )

  const onEvents = useMemo(
    () => ({
      datazoom: (params: unknown): void => {
        const next = parseZoomEvent(params)
        if (next) range.current = next
        setActive(null)
        clearTimeout(timer.current)
        timer.current = setTimeout(() => setSettled(range.current), 150)
      },
    }),
    [],
  )

  const read = useCallback(() => range.current, [])
  const zoomed = useMemo(() => isZoomed(dates, settled), [dates, settled])
  const reset = useCallback(() => apply('all'), [apply])
  return { read, version, settled, onEvents, shortcuts, active, apply, zoomed, reset }
}

/** Whether the period buttons are drawn: "전체" alone is no choice, so a series that covers none of the history windows has none. */
export function hasPeriodButtons(zoom: ChartZoom): boolean {
  return zoom.shortcuts.length >= 2
}

export function PeriodShortcuts({ zoom }: { zoom: ChartZoom }) {
  if (!hasPeriodButtons(zoom)) return null
  return <Segmented label="기간 확대" hideLabel value={zoom.active} options={zoom.shortcuts} onChange={zoom.apply} wrap />
}

interface ZoneNoteProps {
  zones: readonly DataZone[]
  /** Whose lines the zones describe, in words. */
  scope: string
  nameOf(assetId: string): string
  theme: ChartTheme
  /** The phone's charts mark these spans with a dashed line instead of shading them. */
  dashed?: boolean
}

/**
 * The text twin of the shaded zones, under the chart. Says whose lines they cover, then one row per span with the level
 * and which assets are not a real product return there.
 */
export function ZoneNote({ zones, scope, nameOf, theme, dashed }: ZoneNoteProps) {
  if (zones.length === 0) return null
  const rows = zoneRows(zones, nameOf)
  const plain = allActual(zones)
  return (
    <div className="note" data-testid="zone-note">
      <p style={{ margin: 0 }}>
        <strong>데이터 구간</strong> · {scope} 기준
        {plain ? '. 분석 구간 전체가 실제 상품 실적입니다.' : `. ${dashed ? '점선은' : '음영은'} 실제 상품 실적이 아닌 자산이 하나라도 들어 있는 구간입니다.`}
      </p>
      {plain ? null : (
        <ul style={{ margin: 'var(--space-1) 0 0', padding: 0, listStyle: 'none', display: 'grid', gap: 2 }}>
          {rows.map((row) => (
            <li key={row.start} style={{ display: 'flex', alignItems: 'flex-start', gap: 8 }}>
              <span
                aria-hidden="true"
                hidden={dashed}
                style={{ position: 'relative', flex: 'none', width: 22, height: 8, marginTop: 6, alignSelf: 'flex-start', border: `1px solid ${theme.axisLine}`, overflow: 'hidden' }}
              >
                <span style={{ position: 'absolute', inset: 0, background: theme.neutral, opacity: ZONE_OPACITY[row.level] }} />
              </span>
              <span style={{ fontVariantNumeric: 'tabular-nums' }}>
                <Day day={row.start} /> ~ <Day day={row.end} />
                <strong style={{ marginLeft: 6 }}>{row.label}</strong>
                {row.details.length > 0 ? <span style={{ color: 'var(--ink-3)' }}> · {row.details.join(', ')}</span> : null}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
