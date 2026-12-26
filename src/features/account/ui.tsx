// Small pieces the account screens share.

import type { ReactNode } from 'react'
import { errorText } from '../../api/gatewaySession'
import { HelpTip, type HelpTipProps } from '../../components/HelpTip'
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
      <p className="acct-error__text">{errorText(error)}</p>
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
      <p className="acct-error__text">상태를 다시 읽지 못했습니다. 정지 상태와 장부는 마지막으로 읽은 값입니다. 다시 읽기 전에는 주문을 내지 마세요.</p>
      <button type="button" className="btn" onClick={onRetry} data-testid="status-retry">
        다시 시도
      </button>
    </div>
  )
}

/** Shows the loading line, the error with a retry, or the data. */
export function Loaded<T>({ resource, reload, children, what }: { resource: Resource<T>; reload(): void; children(data: T): ReactNode; what: string }) {
  if (resource.status === 'loading') return <p className="acct-muted" role="status">{what}을(를) 읽는 중입니다.</p>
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
