// Small pieces the account screens share.

import type { ReactNode } from 'react'
import { GatewayError } from '../../api/gateway'
import type { Resource } from './useResource'

export function Card({ title, children, testId, aside }: { title?: string; children: ReactNode; testId?: string; aside?: ReactNode }) {
  return (
    <section className="acct-card" data-testid={testId}>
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

/** What a failed read means to the owner, in one line. */
export function errorText(error: unknown): string {
  if (!(error instanceof GatewayError)) return '예기치 않은 오류가 났습니다.'
  switch (error.code) {
    case 'network':
      return '게이트웨이에 연결하지 못했습니다. Tailscale 연결과 Mac이 켜져 있는지 확인하세요.'
    case 'bad_response':
      return '게이트웨이의 답을 읽지 못했습니다. 이 주소가 게이트웨이를 가리키는지 확인하세요.'
    case 'RATE_LIMITED':
      return '요청이 많아 잠시 막혔습니다. 잠시 뒤에 다시 시도하세요.'
    case 'ORIGIN_MISMATCH':
      return '요청이 허용된 주소에서 오지 않았습니다. 홈 화면 앱의 주소를 확인하세요.'
    default:
      return `게이트웨이가 오류를 돌려주었습니다(${error.code}).`
  }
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
