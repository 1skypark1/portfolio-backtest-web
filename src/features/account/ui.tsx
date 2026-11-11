// Small pieces the account screens share.

import type { CSSProperties, ReactNode } from 'react'
import { errorText } from '../../api/gatewaySession'
import type { Resource } from './useResource'

export { errorText }

/**
 * `flow` is the card's place in the one-column order (phone, tablet, rail widths). The columns are built for the 1440+ layout
 * and a card that sits in the other column there would otherwise move in the stack; `order` puts it back, so the narrow
 * layouts keep the sequence they had before the columns (#40).
 */
export function flowStyle(flow?: number): CSSProperties | undefined {
  return flow === undefined ? undefined : { order: flow }
}

export function Card({ title, children, testId, aside, flow }: { title?: string; children: ReactNode; testId?: string; aside?: ReactNode; flow?: number }) {
  return (
    <section className="acct-card" data-testid={testId} style={flowStyle(flow)}>
      {title ? (
        <div className="acct-card__head">
          <h2 className="acct-card__title">{title}</h2>
          {aside}
        </div>
      ) : null}
      {children}
    </section>
  )
}

/**
 * The two columns of an account screen: what is read on the left (3), state and lists on the right (2). They sit side by side
 * only when the app container is 1440 wide or more; below that both columns dissolve (display: contents) and the cards stack
 * in document order, main first, as they always did (#40).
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
