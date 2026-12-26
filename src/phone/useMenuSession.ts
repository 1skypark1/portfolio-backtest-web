// The session behind 내 메뉴, the same on every tab: PhoneHome holds it for the home and the log, TabMenu for the others.
// It reads the status once per tab change, again when the menu opens and when the app returns, and tells the warning line
// what it read, so that the line and the menu agree.

import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from 'react'
import type { GatewayError } from '../api/gateway'
import { focusIfLost, focusLost } from '../components/focus'
import { useAccountSession } from '../features/account/session'
import { useReread } from '../features/account/useReread'
import { routeFromHash } from '../router/router'
import type { TabId } from '../router/tabs'
import { forgetFlight, readFlight, recordAccepted, settleAccepted, subscribeFlight } from './flight'
import { MENU_BUTTON, MENU_CLOSED, type MenuState } from './PhoneMenu'
import { applyRead, forgetWarnings, knownWarnings, noteWarnings, readWarnings, warningsMark } from './warnings'

/** What the gateway took and the screen could not read back. */
export const ACCEPTED = { halt: '주문 정지', cancel: '목표 변경 취소' } as const

interface Options {
  /** A failed read on a tab change keeps the open session (every screen but the log, which shows the error). */
  keep: boolean
  /** Where the focus goes when the screens give way to an error, if it was on what went away. */
  retry: string
  /** The app came back with a session open: the screen reads its own data again. */
  onReturn?(): void
}

export function useMenuSession(tab: TabId, { keep, retry, onReturn }: Options) {
  const { phase, check, value, reread, reading } = useAccountSession(tab, undefined, keep)
  const [menu, setMenu] = useState<MenuState>(MENU_CLOSED)
  // What the gateway took or refused is held for every tab (flight.ts). A read sent before an answer never replaces it:
  // the status is read again as the answer comes, and only the newest read counts.
  const flight = useSyncExternalStore(subscribeFlight, readFlight, readFlight)
  const accepted = flight.accepted
  // The failed read there already was when this screen first heard of the acceptance (none as a rule).
  const before = useRef<{ id: number; unread: GatewayError | null } | null>(null)
  const heard = useRef({ accepted: readFlight().accepted?.id, failed: readFlight().failed?.id })
  const answered = useEffectEvent(() => {
    const now = readFlight()
    const news = (now.accepted && now.accepted.id !== heard.current.accepted) || (now.failed && now.failed.id !== heard.current.failed)
    if (now.accepted && now.accepted.id !== heard.current.accepted) before.current = { id: now.accepted.id, unread: value?.unread ?? null }
    heard.current = { accepted: now.accepted?.id, failed: now.failed?.id }
    if (news) void reread()
  })
  useEffect(() => subscribeFlight(() => answered()), [])
  // The retry takes the focus where the screens it replaces had it. On a first open that fails nothing had it.
  const cameDown = useRef(false)
  const signedIn = useRef(false)
  if (value) signedIn.current = true

  // The app came back to the front, or a notification was tapped.
  const again = (): void => {
    if (phase.kind === 'error') {
      // With nothing focused, neither the failure of this read nor its success moves the focus.
      if (document.activeElement === document.body) cameDown.current = signedIn.current = false
      void reread()
      return
    }
    // The login screen has nothing to ask again.
    if (phase.kind === 'anon') return
    // A first read can be on its way for good (the gateway out of reach, and a fetch has no time limit): the new one counts.
    if (!value) {
      void reread()
      return
    }
    void value.refresh()
    onReturn?.()
  }
  useReread(again, () => {
    // A notification is about the plan: a menu with nothing stacked on it gets out of the way.
    const open = document.querySelectorAll('dialog[open], .tip__pop')
    if (menu.sub === null && open.length === 1 && open[0]?.getAttribute('data-testid') === 'phone-menu') setMenu(MENU_CLOSED)
    again()
  })

  // The menu shows the state it was opened on.
  const opened = useEffectEvent(() => {
    if (phase.kind !== 'anon') void reread()
  })
  useEffect(() => {
    if (menu.menu) opened()
  }, [menu.menu])

  // Back, or any other move of the address, leaves the menu and what is on it. A notification's address is not a move of
  // the reader's: `tapped` above says what it closes.
  const moved = useEffectEvent(() => {
    if (routeFromHash(window.location.hash).tab === 'rebalance' || (!menu.menu && menu.sub === null)) return
    setMenu(MENU_CLOSED)
    focusIfLost(MENU_BUTTON)
  })
  useEffect(() => {
    const listen = (): void => moved()
    window.addEventListener('hashchange', listen)
    return () => window.removeEventListener('hashchange', listen)
  }, [])

  // A session that ends takes the open sheets, the known warnings and what was asked in it with it. A first answer of
  // "not signed in" ends nothing: what the reader opened while it was on its way stays.
  useEffect(() => {
    if (phase.kind !== 'anon') return
    forgetWarnings()
    if (!signedIn.current && !phase.expired) return
    setMenu(MENU_CLOSED)
    forgetFlight()
    // Only a session that ended: on a first open nothing had the focus, and the button would be ringed for no reason.
    if (signedIn.current) focusIfLost(MENU_BUTTON)
  }, [phase.kind])

  // Down: the status went away, or an accepted halt or cancel cannot be confirmed. The sheets of the session go with it,
  // and the menu must not cover the retry.
  const prior = accepted && before.current?.id === accepted.id ? before.current.unread : null
  const unconfirmed = accepted !== null && Boolean(value?.unread) && value?.unread !== prior
  const down = phase.kind === 'error' || unconfirmed
  const [shownDown, setShownDown] = useState(down)
  // A sheet that went with the status gives the focus back to the button that opened it: it belongs on the retry.
  const [tookSheet, setTookSheet] = useState(false)
  if (down !== shownDown) {
    setShownDown(down)
    setTookSheet(down && signedIn.current && (menu.menu || menu.sub !== null) && menu.sub !== 'settings')
    // The settings need no session: they stay.
    if (down && signedIn.current) setMenu((now) => (now.sub === 'settings' ? now : MENU_CLOSED))
  }
  useEffect(() => {
    if (!down) return
    if (tookSheet) requestAnimationFrame(() => (document.activeElement?.matches(MENU_BUTTON) || focusLost()) && document.querySelector<HTMLElement>(retry)?.focus())
    else if (signedIn.current || cameDown.current) focusIfLost(retry)
    cameDown.current = true
  }, [down])

  // A status that was read says whether orders are halted. Off the home, the warning line also needs the plan and the
  // account; the home reads those for itself.
  const read = value && !value.unread ? value.status : null
  useEffect(() => {
    if (!read || !value) return
    noteWarnings({ halted: read.halted })
    settleAccepted()
    if (cameDown.current) {
      cameDown.current = false
      focusIfLost(MENU_BUTTON)
    }
    if (tab === 'home' || tab === 'rebalance') return
    const mark = warningsMark()
    const mine = new AbortController()
    void readWarnings(value.gateway, read, mine.signal, knownWarnings()).then((next) => {
      if (!mine.signal.aborted) applyRead(mark, next)
    })
    return () => mine.abort()
    // Once per status read, not again because the tab or the session value changed around the same status.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read])

  return {
    phase,
    check,
    value,
    menu,
    setMenu,
    /** What to say was accepted and not read back, or null. */
    notice: accepted !== null && (phase.kind === 'error' || unconfirmed) ? accepted.what : null,
    onCancelled: (): void => recordAccepted('cancel'),
    /** Why the menu has no status to show: an error to say and retry, or a first read on its way. */
    unavailable:
      phase.kind === 'error' || phase.kind === 'checking'
        ? { error: phase.kind === 'error' ? phase.error : null, reading, onRetry: () => void reread() }
        : undefined,
  }
}
