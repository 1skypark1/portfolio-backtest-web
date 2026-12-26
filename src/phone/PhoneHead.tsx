// The top of a phone screen (#182): a 44px row with a 28px title and, at its right end, the 내 메뉴 button. Scrolled, the
// same row is a bar with a 17px title and a hairline. The home leads with its total instead of a title, and the log with
// its own head, so on those two the row takes no room until the screen is scrolled.

import { useEffect, useState } from 'react'
import { phoneLabelOf, phoneTabOf, type TabId } from '../router/tabs'
import './head.css'

export function PhoneHead({ tab }: { tab: TabId }) {
  const [scrolled, setScrolled] = useState<{ tab: TabId; by: number }>({ tab, by: 0 })
  // Scroll events do not bubble, so they are caught on their way down; only the screen's own scroller counts.
  useEffect(() => {
    const onScroll = (event: Event): void => {
      const node = event.target
      if (node instanceof HTMLElement && node.matches('.view .acct, .view .plab__scroll, .view .pfut__scroll')) setScrolled({ tab, by: node.scrollTop })
    }
    document.addEventListener('scroll', onScroll, true)
    return () => document.removeEventListener('scroll', onScroll, true)
  }, [tab])

  const owner = phoneTabOf(tab)
  const own = owner === 'home'
  // Past the total on the home; as soon as anything moves elsewhere.
  const collapsed = scrolled.tab === tab && scrolled.by > (own ? 56 : 4)
  return (
    // The screen names itself with its own heading: this title is for the eye.
    <div className="phead" data-own={own} data-collapsed={collapsed} data-testid="phone-head" aria-hidden="true">
      <span className="phead__title">{phoneLabelOf(owner)}</span>
    </div>
  )
}
