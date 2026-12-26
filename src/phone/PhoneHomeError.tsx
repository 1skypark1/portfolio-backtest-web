// The phone home's screens when there is nothing to show yet: reading, not read, or the gateway out of reach. They have the
// same title and cards as the home.

import type { ReactNode } from 'react'
import { GatewayError } from '../api/gateway'
import { errorText } from '../api/gatewaySession'
import { Bracketed } from '../components/Bracketed'
import { HelpTip } from '../components/HelpTip'
import { StateHead } from './StateHead'

/** No answer at all, or the answer of a proxy with nothing behind it: the service on the Mac is not up. */
export const outage = (error: unknown): boolean => error instanceof GatewayError && (error.code === 'network' || error.status === 502)

export const OUTAGE_TITLE = 'Mac에 연결하지 못했습니다'

/** Which request failed. Only the status read being out says that the service is down. */
export type Failed = 'status' | 'account' | 'plan'

export const OUTAGE_SOON = 'Mac의 서비스는 보통 1~2분 안에 다시 켜집니다. 그 뒤 다시 시도하세요.'
const OUTAGE_HELP = [
  '주문 정지와는 다릅니다.',
  'Mac의 서비스가 응답하지 않습니다. 계속 이러면 Mac이 켜져 있고 서비스 사용자가 로그인되어 있는지 보세요.',
  '폰이 tailnet에 붙지 않아도 이렇게 보이니 Tailscale 연결도 확인하세요.',
]

export const OutageHelp = () => <HelpTip title={OUTAGE_TITLE} paragraphs={OUTAGE_HELP} />

/** Why a read failed, where one line says it (the wide screens and 내 메뉴): a Mac out of reach in the home's words. */
export const FailureWords = ({ error }: { error: unknown }) =>
  outage(error) ? (
    <>
      {`${OUTAGE_TITLE}. ${OUTAGE_SOON}`} <OutageHelp />
    </>
  ) : (
    <Bracketed>{errorText(error)}</Bracketed>
  )

/** `first` is a read with nothing from before it: there is no "again". */
const failedTitle = (failed: Failed, first: boolean, answered: boolean): string => {
  const again = first ? '' : '다시 '
  if (failed === 'account') return `계좌를 ${again}읽지 못했습니다`
  if (failed === 'plan') return `계획을 ${again}읽지 못했습니다`
  return answered ? '상태를 다시 읽지 못했습니다' : '읽지 못했습니다'
}

/** Why the read failed, with a way to try again. */
export function ReadFailure({ error, failed, onRetry, titled = true, glyph = false, first = false, answered = false }: { error: unknown; failed: Failed; onRetry?: () => void; titled?: boolean; glyph?: boolean; first?: boolean; /** The account or the plan answered, so the Mac was reached. */ answered?: boolean }) {
  const down = failed === 'status' && !answered && outage(error)
  const title = titled ? <p className="phfail__title">{down ? OUTAGE_TITLE : failedTitle(failed, first, answered)}</p> : null
  return (
    <div className="phfail" role="alert" data-testid="gateway-error">
      {glyph ? (
        // Alone on the screen, the card has its sign as the state card has one.
        <StateHead tone="warn">{title}</StateHead>
      ) : (
        title
      )}
      {down ? (
        <p>
          {OUTAGE_SOON} <OutageHelp />
        </p>
      ) : (
        // One request out while another answered: the error's own words would say the Mac was not reached.
        <p>{outage(error) || (failed === 'status' && answered) ? '잠시 뒤 다시 시도하세요.' : errorText(error)}</p>
      )}
      {onRetry ? (
        <button type="button" className="pbtn pbtn--primary" onClick={onRetry} data-testid="retry">
          다시 시도
        </button>
      ) : null}
    </div>
  )
}

/** A screen of the home that has no values: its title, then cards. */
export function PlainScreen({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="phscreen">
      <h1 className="phome__h1">{title}</h1>
      {children}
    </div>
  )
}
