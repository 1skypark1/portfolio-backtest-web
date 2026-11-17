// Where an open "?" popover goes within the part of its scroll area that is on the screen (#54): the scroll area moves by the least
// amount that brings the whole box in, the "?" too when both fit, and a box taller than that part is capped and scrolls inside.

import { describe, expect, it } from 'vitest'
import { placeInView, sideFor } from './helpTipPlacement'

// The 1440×900 lab: the results scroll area is on the screen from 622 to 900, under the pinned display.
const visible = { top: 622, bottom: 900 }

describe('placeInView', () => {
  it('leaves a popover that is already inside the visible part where it is', () => {
    expect(placeInView({ visible, mark: { top: 640, bottom: 656 }, box: { top: 664, bottom: 800 } })).toEqual({ scrollBy: 0, maxHeight: null })
  })

  it('scrolls up a "?" opened under the pinned display until the "?" and its box are inside, 8px clear of the edge', () => {
    // The weights "?" as measured before the fix: the "?" at 538, the box 562 to 794. Both fit in 278px with the margins: 530 → 622.
    expect(placeInView({ visible, mark: { top: 538, bottom: 554 }, box: { top: 562, bottom: 794 } })).toEqual({ scrollBy: -92, maxHeight: null })
  })

  it('scrolls down a box that runs past the bottom of the visible part', () => {
    expect(placeInView({ visible, mark: { top: 700, bottom: 716 }, box: { top: 724, bottom: 920 } })).toEqual({ scrollBy: 28, maxHeight: null })
  })

  it('shows the box alone when the "?" and the box do not fit together', () => {
    // 492 to 788 is 296px, more than 278; the box with its margins is 272px: its top goes to 622 + 8.
    expect(placeInView({ visible, mark: { top: 500, bottom: 516 }, box: { top: 524, bottom: 780 } })).toEqual({ scrollBy: -106, maxHeight: null })
  })

  it('caps a box taller than the visible part to it, less the margins, and brings its top in', () => {
    // The monthly returns box as measured before the fix: 273px tall, more than 278 - 16. Capped to 262, its top goes to 630.
    expect(placeInView({ visible, mark: { top: 497, bottom: 513 }, box: { top: 521, bottom: 794 } })).toEqual({ scrollBy: -109, maxHeight: 262 })
  })
})

// Sideways (#59): from 1024 the box is up to 480px wide, so a "?" can be too far left for a box that opens leftwards as well as too far
// right for one that opens rightwards. The side is the one the box fits on, the aligned one when both do.
describe('sideFor', () => {
  const viewport = 1440

  it('keeps the side the box was laid out on when it fits', () => {
    // A "?" at 300–316 and a 480px box from 290: 290 to 770.
    expect(sideFor({ box: { left: 290, right: 770 }, mark: { left: 300, right: 316 }, viewport })).toBeNull()
  })

  it('moves a box that runs past the right edge to the left of the "?"', () => {
    // A "?" at 1200–1216: 1190 + 480 = 1670 is off the screen; leftwards it spans 746 to 1226.
    expect(sideFor({ box: { left: 1190, right: 1670 }, mark: { left: 1200, right: 1216 }, viewport })).toBe('left')
  })

  it('moves a box that runs past the left edge to the right of the "?"', () => {
    // A "?" at 300–316 opening leftwards: its right edge is 326, so it spans -154 to 326.
    expect(sideFor({ box: { left: -154, right: 326 }, mark: { left: 300, right: 316 }, viewport })).toBe('right')
  })

  it('keeps 4px clear of both edges', () => {
    expect(sideFor({ box: { left: 3, right: 343 }, mark: { left: 13, right: 29 }, viewport })).toBeNull()
    expect(sideFor({ box: { left: 1097, right: 1437 }, mark: { left: 1107, right: 1123 }, viewport })).toBe('left')
  })

  it('stays where it is when neither side fits', () => {
    expect(sideFor({ box: { left: 150, right: 630 }, mark: { left: 160, right: 176 }, viewport: 600 })).toBeNull()
  })
})
