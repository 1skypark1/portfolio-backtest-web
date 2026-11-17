// Where an open "?" popover goes: up or down in its scroll area (#54) and to which side of its "?" (#59). A popover sits in the flow of its scroll area (the lab results, a panel, a screen), so the area
// clips it: under the lab's pinned display at 1440 a "?" scrolled near the top opened a box whose upper part was cut off by the results
// area. On opening, the area scrolls by the least amount that shows the whole box, and the "?" too when both fit; a box taller than the
// visible part is capped to it and its paragraphs scroll inside. The area never reaches over the pinned display, so neither does the box.

/** A vertical span on the screen, in CSS pixels from the top of the viewport. */
export interface Span {
  top: number
  bottom: number
}

export interface Placement {
  /** How far to scroll the area down (negative: up). */
  scrollBy: number
  /** The box's height cap in px, or null when it fits as it is. */
  maxHeight: number | null
}

/** The clear space kept between the box (or the "?") and the edge of the visible part. */
const MARGIN = 8

/** The least scroll that brings `box` (and `mark`, the "?", when both fit) inside `visible`, MARGIN clear of its edges. */
export function placeInView({ visible, mark, box }: { visible: Span; mark: Span; box: Span }): Placement {
  const height = visible.bottom - visible.top
  const room = Math.max(height - 2 * MARGIN, 0)
  const maxHeight = box.bottom - box.top > room ? room : null
  const bottom = (maxHeight === null ? box.bottom : box.top + maxHeight) + MARGIN
  const topWithMark = Math.min(mark.top, box.top) - MARGIN
  const top = bottom - topWithMark <= height ? topWithMark : box.top - MARGIN
  const scrollBy = top < visible.top ? top - visible.top : bottom > visible.bottom ? bottom - visible.bottom : 0
  return { scrollBy, maxHeight }
}

/** The nearest ancestor that scrolls vertically, or null when only the page does. A sideways scroller (`.scroll-x`) computes as one
 * too, which is one more reason a "?" never sits inside it (docs/design/screen-structure.md). */
function scrollAreaOf(element: HTMLElement): HTMLElement | null {
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if ((overflowY === 'auto' || overflowY === 'scroll') && node.scrollHeight > node.clientHeight) return node
  }
  return null
}

const spanOf = (element: Element): Span => {
  const { top, bottom } = element.getBoundingClientRect()
  return { top, bottom }
}

/** Caps `box` and scrolls its area (or the page) so the box, and the "?" `mark` when they fit, are on the screen inside the area. */
export function fitInView(box: HTMLElement, mark: HTMLElement): void {
  const area = scrollAreaOf(box)
  const screen = { top: 0, bottom: document.documentElement.clientHeight }
  let visible = screen
  if (area) {
    const top = area.getBoundingClientRect().top + area.clientTop
    visible = { top: Math.max(top, screen.top), bottom: Math.min(top + area.clientHeight, screen.bottom) }
  }
  const { scrollBy, maxHeight } = placeInView({ visible, mark: spanOf(mark), box: spanOf(box) })
  if (maxHeight !== null) box.style.maxHeight = `${maxHeight}px`
  if (scrollBy !== 0) (area ?? window).scrollBy({ top: scrollBy, behavior: 'instant' })
}

/** The side of its "?" a box opens on. */
export type Side = 'left' | 'right'

/** A horizontal span on the screen, in CSS pixels from the left of the viewport. */
export interface Run {
  left: number
  right: number
}

export interface Across {
  /** The side to force, or null: the side the box was laid out on. */
  side: Side | null
  /** How far to slide the box sideways (negative: left) once on that side. */
  shift: number
}

/** The clear space kept between a box and the left or right edge of the visible part. */
const EDGE = 4
/** How far the box reaches past its "?" on the side it is anchored to (`left`/`right: -10px` in helpTip.css). */
const OVERHANG = 10

/**
 * Where an open box goes sideways (#59). `box` is laid out on the side its `align` gave it, `visible` is the part of the screen the
 * box is drawn in: the viewport less what a scroll area (a lab panel, the results) clips on the left or right. From 1024 the box is up
 * to 480px wide, so a "?" can be too far right for a box that opens rightwards and too far left for one that opens leftwards. The
 * other side of the "?" is taken when the box runs past an edge there and fits on it; when it fits on neither (a "?" in the middle of
 * a narrow panel) it keeps its side and slides into the visible part, under its "?", which it does not cover.
 */
export function placeAcross({ box, mark, visible }: { box: Run; mark: Run; visible: Run }): Across {
  const room = { left: visible.left + EDGE, right: visible.right - EDGE }
  const fits = (run: Run): boolean => run.left >= room.left && run.right <= room.right
  if (fits(box)) return { side: null, shift: 0 }
  const width = box.right - box.left
  const opensRightwards = Math.abs(box.left - (mark.left - OVERHANG)) <= Math.abs(box.right - (mark.right + OVERHANG))
  const other: Run = opensRightwards ? { left: mark.right + OVERHANG - width, right: mark.right + OVERHANG } : { left: mark.left - OVERHANG, right: mark.left - OVERHANG + width }
  if (fits(other)) return { side: opensRightwards ? 'left' : 'right', shift: 0 }
  const left = Math.max(room.left, Math.min(box.left, room.right - width))
  return { side: null, shift: left - box.left }
}

/** The part of the screen the sides of `element` can be drawn in: the viewport, less what an ancestor that clips sideways cuts off. */
export function visibleAcross(element: HTMLElement): Run {
  const visible = { left: 0, right: document.documentElement.clientWidth }
  for (let node = element.parentElement; node && node !== document.body; node = node.parentElement) {
    const { overflowX } = getComputedStyle(node)
    if (overflowX === 'visible') continue
    const left = node.getBoundingClientRect().left + node.clientLeft
    visible.left = Math.max(visible.left, left)
    visible.right = Math.min(visible.right, left + node.clientWidth)
  }
  return visible
}
