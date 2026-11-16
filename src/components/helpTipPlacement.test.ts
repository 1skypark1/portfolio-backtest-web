// Where an open "?" popover goes within the part of its scroll area that is on the screen (#54): the scroll area moves by the least
// amount that brings the whole box in, the "?" too when both fit, and a box taller than that part is capped and scrolls inside.

import { describe, expect, it } from 'vitest'
import { placeInView } from './helpTipPlacement'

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
