// One line over days (the account value on the home at every width, a market asset's closes on a phone): grid values in a column of their own on
// the right, a few days below and a dot on the last value. A finger or the arrow keys read a day. Positions are layout only.

import { useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { dateLabels, valueScale, type AxisUnit } from './axisTicks'
import { chartIndices } from './dataZones'
import './trendChart.css'

const W = 300
const H = 100

/** Whether the three days under the line have no room side by side, measured as they are written. */
function useTightDays(wordsKey: string) {
  const box = useRef<HTMLElement>(null)
  const [tight, setTight] = useState(false)
  useLayoutEffect(() => {
    const element = box.current
    if (!element) return
    const check = (): void => {
      const words = [...element.children].map((word) => word.getBoundingClientRect().width)
      const gap = parseFloat(getComputedStyle(element).columnGap) || 0
      setTight(words.length === 3 && words.reduce((a, b) => a + b, 0) + 2 * gap > element.getBoundingClientRect().width)
    }
    check()
    // The words are watched too: larger text changes their width and not the box's.
    const observer = new ResizeObserver(check)
    for (const target of [element, ...element.children]) observer.observe(target)
    return () => observer.disconnect()
  }, [wordsKey])
  return { box, tight }
}

interface Props {
  dates: readonly string[]
  values: readonly number[]
  unit: AxisUnit
  /** The words for one day's value, said in the reading and to a screen reader. */
  value(index: number): string
  label: string
  testId: string
  /** A fact about the line that stays on the screen. */
  note?: ReactNode
}

export function TrendChart({ dates, values, unit, value, label, testId, note }: Props) {
  const [picked, setPicked] = useState<number | null>(null)
  const plotRect = useRef<DOMRect | null>(null)
  const last = values.length - 1
  const days = last < 0 ? [] : last === 0 ? [0] : last === 1 ? [0, 1] : [0, Math.round(last / 2), last]
  const words = useMemo(() => dateLabels(days.map((i) => dates[i]!)), [dates, last])
  const { box, tight } = useTightDays(words.join('\0'))
  const drawing = useMemo(() => {
    if (last < 0 || !values.every(Number.isFinite)) return null
    const data = Float64Array.from(values)
    const indices = chartIndices(data.length, [data], { from: 0, to: last })
    const low = data.reduce((a, b) => Math.min(a, b))
    const high = data.reduce((a, b) => Math.max(a, b))
    const scale = valueScale({ lo: low, hi: high, unit })
    const x = (i: number): number => (last === 0 ? W / 2 : (i / last) * W)
    const y = (v: number): number => H - ((v - scale.min) / (scale.max - scale.min)) * H
    return { scale, x, y, line: indices.map((i) => `${x(i).toFixed(1)},${y(data[i]!).toFixed(1)}`).join(' ') }
  }, [values, last, unit])
  if (last < 0) return null

  // A reading is kept only while it names a day of the line that is drawn.
  const at = picked !== null && picked <= last ? picked : null
  const read = at ?? last

  const pickAt = (event: PointerEvent<HTMLElement>, rect: DOMRect): void => {
    if (rect.width <= 0) return
    const next = Math.round(Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)) * last)
    setPicked((prev) => (prev === next ? prev : next))
  }
  const onDown = (event: PointerEvent<HTMLElement>): void => {
    const rect = event.currentTarget.getBoundingClientRect()
    plotRect.current = rect
    pickAt(event, rect)
  }
  const onMove = (event: PointerEvent<HTMLElement>): void => {
    pickAt(event, plotRect.current ?? event.currentTarget.getBoundingClientRect())
  }
  const clearRect = (): void => {
    plotRect.current = null
  }
  const onKey = (event: KeyboardEvent): void => {
    const to = { ArrowLeft: read - 1, ArrowDown: read - 1, ArrowRight: read + 1, ArrowUp: read + 1, Home: 0, End: last }[event.key]
    if (to === undefined) return
    event.preventDefault()
    setPicked(Math.min(last, Math.max(0, to)))
  }

  return (
    <figure className="trend" data-testid={testId}>
      <div className="trend__head">
        <p className="trend__reading" data-testid={`${testId}-reading`} data-picked={at !== null}>
          {/* Each on one line: large text breaks between the two and not inside a number. */}
          <span>{dates[read]}</span> · <span>{value(read)}</span>
        </p>
        {note ? <p className="trend__note">{note}</p> : null}
      </div>
      <div className="trend__grid">
        <div
          className="trend__plot"
          role="slider"
          tabIndex={0}
          aria-label={label}
          aria-valuemin={0}
          aria-valuemax={last}
          aria-valuenow={read}
          aria-valuetext={`${dates[read]}, ${value(read)}`}
          data-testid={`${testId}-scrub`}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={clearRect}
          onPointerCancel={clearRect}
          onPointerLeave={clearRect}
          onKeyDown={onKey}
        >
          {drawing ? (
            <>
              <svg className="trend__svg" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
                {drawing.scale.ticks.map((tick) => (
                  <line key={tick} className="trend__rule" x1="0" x2={W} y1={drawing.y(tick)} y2={drawing.y(tick)} vectorEffect="non-scaling-stroke" />
                ))}
                {last > 0 ? <polyline className="trend__line" points={drawing.line} fill="none" vectorEffect="non-scaling-stroke" /> : null}
                {at !== null ? <line className="trend__cursor" x1={drawing.x(at)} x2={drawing.x(at)} y1="0" y2={H} vectorEffect="non-scaling-stroke" /> : null}
              </svg>
              {/* Outside the stretched drawing, so that it stays round. */}
              <span className="trend__dot" style={{ left: `${(drawing.x(last) / W) * 100}%`, top: `${(drawing.y(values[last]!) / H) * 100}%` }} />
            </>
          ) : null}
        </div>
        <div className="trend__values" aria-hidden="true">
          {drawing?.scale.ticks.map((tick, i) => (
            <span key={tick} style={{ top: `${(drawing.y(tick) / H) * 100}%` }}>
              {drawing.scale.labels[i]}
            </span>
          ))}
          {/* Gives the column the width of its longest word. */}
          {drawing?.scale.ticks.map((tick, i) => (
            <i key={tick}>{drawing.scale.labels[i]}</i>
          ))}
        </div>
        <figcaption className="trend__days" ref={box} data-tight={tight}>
          {words.map((word, i) => (
            <span key={days[i]}>{word}</span>
          ))}
        </figcaption>
      </div>
    </figure>
  )
}
