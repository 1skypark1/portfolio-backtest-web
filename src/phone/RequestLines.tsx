// What is still open, or went wrong, with a request that cannot be taken back (#188), said wherever the owner is: under
// the head, in the warning line's place, and at the foot of whatever sheet is open over it. It reads nothing and shows no
// account data, so it stays through the end of a session.

import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { focusLost } from '../components/focus'
import { dismissFailed, dismissSignOutFailed, resendHalt, type Ask, type Flight } from './flight'
import { useFlight } from './useFlight'
import './request.css'

const ASKED: Record<Ask, string> = { logout: '로그아웃', cancel: '변경 취소', proposal: '목표 제안' }

interface Line {
  key: string
  testId: string
  /** Something went wrong: red, and read out at once. */
  wrong?: boolean
  text: string
  actions?: { label: string; testId?: string; onPress(): void }[]
}

interface Place {
  /** The sheet on top, when one is open: nothing outside it can be seen or pressed. */
  sheet: HTMLElement | null
  /** A screen there says the accepted halt itself. */
  said: boolean
  /** A button there sends the halt again. */
  resends: boolean
}

function linesOf({ sending, failed, halt, cancel, asks, signOutFailed }: Flight, { said, resends }: Place): Line[] {
  const lines: Line[] = []
  const resend = { label: '다시 보내기', testId: 'halt-resend', onPress: resendHalt }
  if (sending) lines.push({ key: 'sending', testId: 'halt-sending', text: '정지를 보내는 중입니다. 아직 답이 없습니다.', actions: sending.slow && !resends ? [resend] : [] })
  if (failed) {
    lines.push({
      key: 'failed',
      testId: 'halt-failed',
      wrong: true,
      text: failed.ended ? failed.message : `주문 정지 요청이 실패했습니다. ${failed.message} 정지 상태를 확인하세요.`,
      // Without a session there is nothing to send it through.
      actions: [...(failed.ended || resends ? [] : [resend]), { label: '확인', onPress: dismissFailed }],
    })
  }
  if (halt && !said) {
    const text = halt.unread ? '주문 정지 요청은 받아들여졌습니다. 상태를 다시 읽지 못했습니다.' : '정지 요청은 받아들여졌습니다. 상태를 읽는 중입니다.'
    lines.push({ key: 'halt', testId: 'halt-accepted', text })
  }
  if (cancel?.unread) lines.push({ key: 'cancel', testId: 'cancel-accepted', text: '목표 변경 취소 요청은 받아들여졌습니다. 상태를 다시 읽지 못했습니다.' })
  for (const ask of asks) {
    if (ask.slow) lines.push({ key: `ask-${ask.id}`, testId: 'ask-slow', text: `${ASKED[ask.what]} 요청에 아직 답이 없습니다. 요청은 나중에 도착할 수 있습니다.` })
  }
  if (signOutFailed !== null) {
    lines.push({ key: 'signout', testId: 'signout-failed', wrong: true, text: `로그아웃하지 못했습니다. ${signOutFailed}`, actions: [{ label: '확인', onPress: dismissSignOutFailed }] })
  }
  return lines
}

const NOWHERE: Place = { sheet: null, said: false, resends: false }

/** Where the lines go and what the screen there already says, watched while there is something to say. */
function usePlace(watch: boolean): Place {
  const [place, setPlace] = useState(NOWHERE)
  useLayoutEffect(() => {
    if (!watch) return
    const look = (): void => {
      const sheets = document.querySelectorAll<HTMLElement>('dialog[open]')
      const sheet = sheets[sheets.length - 1] ?? null
      const on = sheet ?? document.querySelector('.view')
      const drawn = (selector: string): boolean => [...(on?.querySelectorAll(selector) ?? [])].some((node) => node.getClientRects().length > 0)
      const next = { sheet, said: drawn('[data-says="halt"]'), resends: drawn('[data-resends]') }
      setPlace((now) => (now.sheet === next.sheet && now.said === next.said && now.resends === next.resends ? now : next))
    }
    const changes = new MutationObserver(look)
    changes.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['open', 'hidden', 'data-says', 'data-resends'] })
    look()
    return () => changes.disconnect()
  }, [watch])
  return watch ? place : NOWHERE
}

export function RequestLines() {
  const flight = useFlight()
  const watch = Boolean(flight.sending || flight.failed || flight.halt || flight.cancel || flight.asks.length > 0 || flight.signOutFailed !== null)
  const place = usePlace(watch)
  // Inside a sheet they sit under its scrolling part, so that they are seen wherever it is scrolled to.
  const [host] = useState(() => (typeof document === 'undefined' ? null : Object.assign(document.createElement('div'), { className: 'preq-host' })))
  useLayoutEffect(() => {
    if (!place.sheet || !host) return
    place.sheet.append(host)
    return () => host.remove()
  }, [place.sheet, host])

  // A line that goes with the focus on one of its buttons hands it to what is there.
  const held = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (!held.current || held.current.isConnected) return
    held.current = null
    requestAnimationFrame(() => {
      if (!focusLost()) return
      const sheets = document.querySelectorAll<HTMLElement>('dialog[open]')
      const title = sheets[sheets.length - 1]?.querySelector<HTMLElement>('.settings__title')
      if (title) title.tabIndex = -1
      const target = title ?? document.querySelector<HTMLElement>('[data-testid="phone-menu-open"]') ?? document.querySelector<HTMLElement>('.nav [aria-current="page"]')
      target?.focus()
    })
  })

  const lines = linesOf(flight, place)
  if (lines.length === 0) return null
  const drawn = (
    <div
      className="preq-list"
      onFocus={(event) => (held.current = event.target)}
      // Removing what has the focus blurs it with nothing to go to: that one stays remembered.
      onBlur={(event) => {
        if (event.relatedTarget) held.current = null
      }}
    >
      {lines.map((line) => (
        <div key={line.key} className="preq" data-wrong={line.wrong ?? false} data-testid={line.testId} role={line.wrong ? 'alert' : 'status'}>
          <p>{line.text}</p>
          {line.actions?.map((action) => (
            <button key={action.label} type="button" onClick={action.onPress} data-testid={action.testId}>
              {action.label}
            </button>
          ))}
        </div>
      ))}
    </div>
  )
  return place.sheet && host ? createPortal(drawn, host) : drawn
}
