import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GatewayError } from '../../api/gateway'
import { OUTAGE_SOON, OUTAGE_TITLE } from '../../phone/PhoneHomeError'
import { ErrorBox, PlanUnread } from './ui'

const said = (error: unknown): string => renderToString(<ErrorBox error={error} />)

describe('a failed read on the wide screens and in the menu', () => {
  it('says of a Mac out of reach what the phone home says', () => {
    for (const error of [new GatewayError(502, 'INTERNAL'), new GatewayError(0, 'network')]) {
      expect(said(error)).toContain(`${OUTAGE_TITLE}. ${OUTAGE_SOON}`)
    }
  })

  it('keeps the words of an answer that is an error', () => {
    const html = said(new GatewayError(500, 'INTERNAL'))
    expect(html).toContain('Mac이 오류를 돌려주었습니다')
    expect(html).not.toContain(OUTAGE_TITLE)
  })

  it('says it too where the plan could not be read again', () => {
    expect(renderToString(<PlanUnread error={new GatewayError(0, 'network')} onRetry={() => {}} />)).toContain(`${OUTAGE_TITLE}. ${OUTAGE_SOON}`)
  })
})
