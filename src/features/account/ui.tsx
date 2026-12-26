// Small pieces the account screens share.

import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react'
import { SLOW_MS, errorText } from '../../api/gatewaySession'
import { Bracketed } from '../../components/Bracketed'
import { focusIfLost } from '../../components/focus'
import { HelpTip, type HelpTipProps } from '../../components/HelpTip'
import { OUTAGE_SOON, OUTAGE_TITLE, OutageHelp, outage } from '../../phone/PhoneHomeError'
import { STATUS_UNREAD_TEXT } from './haltMessage'
import type { Resource } from './useResource'

export { errorText }

export function Card({ title, children, testId, aside, help }: { title?: string; children: ReactNode; testId?: string; aside?: ReactNode; help?: HelpTipProps }) {
  return (
    <section className="acct-card" data-testid={testId}>
      {title ? (
        <div className="acct-card__head">
          <div className="title-tip">
            <h2 className="acct-card__title">{title}</h2>
            {help ? <HelpTip {...help} /> : null}
          </div>
          {aside}
        </div>
      ) : null}
      {children}
    </section>
  )
}

/**
 * The two columns of an account screen: what is read on the left (3), state, lists and actions on the right (2). They sit
 * side by side only when the app container is 1440 wide or more; below that both columns dissolve (display: contents) and the
 * cards stack in document order. So the main cards must be the first ones of the one-column order and the side cards the
 * rest: the narrow layouts keep the order, and the reading order, they had before the columns (#40).
 */
export function Columns({ main, side }: { main: ReactNode; side: ReactNode }) {
  return (
    <div className="acct-cols">
      <div className="acct-col acct-col--main">{main}</div>
      <div className="acct-col acct-col--side">{side}</div>
    </div>
  )
}

export function ErrorBox({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  return (
    <div className="acct-error" role="alert" data-testid="gateway-error">
      <p className="acct-error__text">
        {outage(error) ? (
          // A Mac out of reach: the words the phone home and the other tabs say.
          <>
            {`${OUTAGE_TITLE}. ${OUTAGE_SOON}`} <OutageHelp />
          </>
        ) : (
          <Bracketed>{errorText(error)}</Bracketed>
        )}
      </p>
      {onRetry ? (
        <button type="button" className="btn" onClick={onRetry} data-testid="retry">
          다시 시도
        </button>
      ) : null}
    </div>
  )
}

/** The status could not be read again: what the screen says about a halt, and whether to place orders, may be old. */
export function StatusUnread({ onRetry }: { onRetry(): void }) {
  return (
    <div className="acct-error" role="alert" data-testid="status-unread">
      <p className="acct-error__text">{STATUS_UNREAD_TEXT}</p>
      <button type="button" className="btn" onClick={onRetry} data-testid="status-retry">
        다시 시도
      </button>
    </div>
  )
}

/** The plan could not be read again: the one on the screen is the last one read. */
export function PlanUnread({ error, onRetry }: { error: unknown; onRetry(): void }) {
  return (
    <div className="acct-error" role="alert" data-testid="plan-unread">
      <p className="acct-error__text">계획을 다시 읽지 못했습니다. 화면의 계획은 마지막으로 읽은 것입니다. {errorText(error)}</p>
      <button type="button" className="btn" onClick={onRetry} data-testid="plan-retry">
        다시 시도
      </button>
    </div>
  )
}

/**
 * Beside the words that say something is being read, for as long as it is: a read has no time limit and may never answer.
 * It is not drawn at first, so a quick read moves nothing.
 */
export function SlowRetry({ onRetry }: { onRetry(): void }) {
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    const timer = window.setTimeout(() => setSlow(true), SLOW_MS)
    return () => window.clearTimeout(timer)
  }, [])
  if (!slow) return null
  return (
    // Ink whatever stands around it: it is drawn inside the phone's tinted status cards too.
    <button type="button" className="btn acct-btn" style={{ color: 'var(--ink)' }} onClick={onRetry} data-testid="slow-retry">
      다시 시도
    </button>
  )
}

/**
 * For a part of a screen that a read draws anew: a control in it that had the focus and is gone hands it to the first
 * element of `selector` that is there. The part gets the handlers.
 */
export function useFocusKept(selector: string): { onFocus(event: FocusEvent): void; onBlur(): void } {
  const focused = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return
    focused.current = null
    focusIfLost(selector)
  })
  return { onFocus: (event) => (focused.current = event.target), onBlur: () => (focused.current = null) }
}

/** Shows the loading line, the error with a retry, or the data. */
export function Loaded<T>({ resource, reload, children, what }: { resource: Resource<T>; reload(): void; children(data: T): ReactNode; what: string }) {
  if (resource.status === 'loading')
    return (
      <>
        <p className="acct-muted" role="status">{what}을(를) 읽는 중입니다.</p>
        <SlowRetry onRetry={reload} />
      </>
    )
  if (resource.status === 'error') return <ErrorBox error={resource.error} onRetry={reload} />
  return <>{children(resource.data)}</>
}

export function Splash({ text }: { text: string }) {
  return (
    <p className="acct-muted acct-splash" role="status">
      {text}
    </p>
  )
}
