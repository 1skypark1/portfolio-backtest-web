// The top of a phone screen (#182): a 52px row with a 28px title and, at its right end, the 내 메뉴 button. Scrolled, the
// same row is a bar with a 17px title and a hairline. The home leads with its total instead of a title, so there the row
// takes no room until the screen is scrolled. The log, a screen under the home, has the way back before its title.

import { useEffect, useState } from 'react'
import { phoneLabelOf, phoneTabOf, type TabId } from '../router/tabs'
import './head.css'

/** The scroller of a screen; only the drawn one counts, the others are in hidden panes. */
const SCREEN = '.view .acct, .view .plab__scroll, .view .pfut__scroll'

export function PhoneHead({ tab, onBack }: { tab: TabId; onBack(): void }) {
  const [scrolled, setScrolled] = useState<{ tab: TabId; by: number }>({ tab, by: 0 })
  // Scroll events do not bubble, so they are caught on their way down. A screen can also be somewhere else with no event:
  // a pane shown again keeps its place, and one drawn anew starts at the top, so the place is read after each such change.
  useEffect(() => {
    const note = (by: number): void => setScrolled((now) => (now.tab === tab && now.by === by ? now : { tab, by }))
    const onScroll = (event: Event): void => {
      const node = event.target
      if (node instanceof HTMLElement && node.matches(SCREEN)) note(node.scrollTop)
    }
    let frame = 0
    const look = (): void => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => note([...document.querySelectorAll<HTMLElement>(SCREEN)].find((node) => node.getClientRects().length > 0)?.scrollTop ?? 0))
    }
    const view = document.querySelector('.view')
    const changes = new MutationObserver(look)
    if (view) changes.observe(view, { childList: true, subtree: true, attributes: true, attributeFilter: ['hidden'] })
    document.addEventListener('scroll', onScroll, true)
    look()
    return () => {
      cancelAnimationFrame(frame)
      changes.disconnect()
      document.removeEventListener('scroll', onScroll, true)
    }
  }, [tab])

  const owner = phoneTabOf(tab)
  const log = tab === 'log'
  const own = owner === 'home' && !log
  // Past the total on the home; as soon as anything moves elsewhere.
  const collapsed = scrolled.tab === tab && scrolled.by > (own ? 56 : 4)
  return (
    // The screen names itself with its own heading: this title is for the eye. The log has none of its own on a phone.
    <div className="phead" data-own={own} data-collapsed={collapsed} data-testid="phone-head" aria-hidden={log ? undefined : true}>
      {log ? (
        <>
          <button type="button" className="phead__back" data-testid="log-back" onClick={onBack}>
            <span aria-hidden="true">‹</span> 홈
          </button>
          <h1 className="phead__title" tabIndex={-1}>
            기록
          </h1>
        </>
      ) : (
        <span className="phead__title">{phoneLabelOf(owner)}</span>
      )}
    </div>
  )
}
