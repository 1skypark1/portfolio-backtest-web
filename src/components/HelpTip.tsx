// A "?" beside a name: the explanation stays hidden until it is pressed (owner, 2026-11-11: long sentences spread on the screen are not tidy).
// A bottom sheet with a 닫기 button on a phone-width app, a popover beside the "?" from 768. One is open at a time; a press outside, the
// Escape key or 닫기 closes it and Escape/닫기 give the focus back to the "?"; the phone sheet also closes when its title is pulled
// down. Any tab can use it: pass the name and the paragraphs.
//
// The body is phrasing content only (`<span>`), so the "?" may sit inside a heading, a paragraph, a table cell or a button's row.

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type ReactNode } from 'react'
import { fitInView, placeAcross, visibleAcross, type Across } from './helpTipPlacement'
import { useSheetDrag } from './useSheetDrag'
import './helpTip.css'

// Which "?" is open. Module-level so opening one closes another without the callers knowing about each other.
let openId: string | null = null
const listeners = new Set<() => void>()
const setOpenId = (id: string | null): void => {
  openId = id
  listeners.forEach((listener) => listener())
}
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

const NOT_MOVED: Across = { side: null, shift: 0 }

export interface HelpTipProps {
  /** What the "?" explains, as the heading of the explanation and the name of the button ("<title> 설명"). */
  title: string
  /** One entry per paragraph. */
  paragraphs: readonly ReactNode[]
  /** `end` opens the popover leftwards, for a "?" near the right edge; `end-wide` only from 1024, for a "?" that is at the right edge only
   * in the two-column layout. A phone sheet spans the width either way. A popover that would run past an edge of the part of the screen it is drawn in
   * on its side opens on the other side on its own, so a "?" in a column that is not at a known place needs no `align`. */
  align?: 'start' | 'end' | 'end-wide'
}

export function HelpTip({ title, paragraphs, align = 'start' }: HelpTipProps) {
  const id = useId()
  const open = useSyncExternalStore(subscribe, () => openId === id, () => false)
  const button = useRef<HTMLButtonElement>(null)
  const wrap = useRef<HTMLSpanElement>(null)
  // Where the box goes sideways when the side its `align` gave it would run past an edge of what is visible (helpTipPlacement.ts).
  const [across, setAcross] = useState<Across>(NOT_MOVED)
  const close = useCallback(
    (giveFocusBack: boolean) => {
      setOpenId(openId === id ? null : openId)
      if (giveFocusBack) button.current?.focus()
    },
    [id],
  )
  // On a phone the box is a sheet: pulling its title down closes it too.
  const drag = useSheetDrag(() => close(true))
  // A "?" that unmounts while open (the tab changes, the row goes) must not leave the module believing it is open.
  useEffect(() => () => (openId === id ? setOpenId(null) : undefined), [id])
  useEffect(() => {
    if (!open) return
    // Without scrolling: the layout effect below already placed the box, and a focus scroll would move it (#54). 닫기 is outside the
    // part of the box that scrolls, so it is in sight.
    // On a phone, where the box is a sheet, its title takes the focus and draws no ring.
    const sheet = wrap.current?.querySelector<HTMLElement>('.tip__pop')
    const first = sheet && getComputedStyle(sheet).position === 'fixed' ? '.tip__title' : '.tip__close'
    wrap.current?.querySelector<HTMLElement>(first)?.focus({ preventScroll: true })
    const onPress = (event: PointerEvent): void => {
      if (event.target instanceof Node && !wrap.current?.contains(event.target)) close(false)
    }
    // Capture, and preventDefault: an open chart that closes on Escape must not close with the explanation.
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      close(true)
    }
    document.addEventListener('pointerdown', onPress)
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('pointerdown', onPress)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open, close])
  // Measured before the first paint of the open popover (on the side its `align` gives it); a closed one goes back to that side.
  useLayoutEffect(() => {
    if (!open) {
      setAcross(NOT_MOVED)
      return
    }
    const pop = wrap.current?.querySelector<HTMLElement>('.tip__pop')
    // The phone sheet is fixed to both edges and the bottom: there is no side to choose and nothing to bring into view.
    if (!pop || !button.current || getComputedStyle(pop).position === 'fixed') return
    const { left, right } = pop.getBoundingClientRect()
    const mark = button.current.getBoundingClientRect()
    setAcross(placeAcross({ box: { left, right }, mark: { left: mark.left, right: mark.right }, visible: visibleAcross(pop) }))
    // Changing the side or sliding moves the box sideways only, so its height and top are already final.
    fitInView(pop, button.current)
  }, [open, align])
  const panel = `${id}-panel`
  const classes = ['tip', align === 'start' ? '' : `tip--${align}`, across.side ? `tip--${across.side}` : ''].filter(Boolean).join(' ')
  return (
    // A press inside must not reach a row that opens a chart on click.
    <span ref={wrap} className={classes} onClick={(event) => event.stopPropagation()}>
      <button ref={button} type="button" className="tip__btn" aria-label={`${title} 설명`} aria-expanded={open} aria-controls={open ? panel : undefined} onClick={() => (open ? close(true) : setOpenId(id))}>
        ?
      </button>
      {open ? (
        <>
          <span className="tip__scrim" onClick={() => close(true)} />
          <span ref={drag} data-sheet="" id={panel} className="tip__pop" role="dialog" aria-label={title} style={across.shift ? ({ '--tip-shift': `${across.shift}px` } as CSSProperties) : undefined}>
            <span className="tip__title" data-sheet-handle="" tabIndex={-1}>{title}</span>
            {/* Only the paragraphs scroll in a capped box (#54): the title and 닫기 stay in sight. */}
            <span className="tip__body">
              {paragraphs.map((paragraph, i) => (
                <span key={i} className="tip__p">
                  {paragraph}
                </span>
              ))}
            </span>
            <button type="button" className="btn tip__close" onClick={() => close(true)}>
              닫기
            </button>
          </span>
        </>
      ) : null}
    </span>
  )
}
