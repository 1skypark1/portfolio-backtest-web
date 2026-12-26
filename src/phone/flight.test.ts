import { beforeEach, describe, expect, it } from 'vitest'
import { GatewayError } from '../api/gateway'
import { sessionOver } from '../api/sessionEnd'
import { dismissFailed, forgetFlight, readFlight, recordAccepted, requestHalt, settleAccepted } from './flight'

const held = () => {
  let answer = () => {}
  let refuse = (_: unknown) => {}
  let sent = 0
  const gateway = {
    postHalt: () => {
      sent += 1
      return new Promise<never>((resolve, reject) => {
        answer = () => resolve(undefined as never)
        refuse = reject
      })
    },
  }
  return { gateway, answer: () => answer(), refuse: (e: unknown) => refuse(e), sent: () => sent }
}

describe('a halt made on the phone', () => {
  beforeEach(() => forgetFlight())

  it('is kept as accepted until a later status read answers', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    expect(readFlight().halting).toBe(true)
    gw.answer()
    await done
    expect(readFlight()).toMatchObject({ halting: false, accepted: { what: 'halt' } })
    settleAccepted()
    expect(readFlight().accepted).toBeNull()
  })

  it('is sent once while the first one has not answered', async () => {
    const gw = held()
    const first = requestHalt(gw.gateway)
    await requestHalt(gw.gateway)
    expect(gw.sent()).toBe(1)
    gw.answer()
    await first
  })

  it('keeps why it failed until that is put away', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    gw.refuse(new GatewayError(0, 'network'))
    await done
    expect(readFlight().failed?.message).toContain('게이트웨이에 연결하지 못했습니다')
    expect(readFlight().accepted).toBeNull()
    dismissFailed()
    expect(readFlight().failed).toBeNull()
  })

  it('says nothing to the next session about a request of an ended one', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    forgetFlight()
    gw.answer()
    await done
    expect(readFlight()).toEqual({ halting: false, accepted: null, failed: null })
  })

  it('is forgotten when any session ends', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    gw.refuse(new GatewayError(0, 'network'))
    await done
    sessionOver()
    expect(readFlight().failed).toBeNull()
  })

  it('also keeps an accepted cancel', () => {
    recordAccepted('cancel')
    expect(readFlight().accepted?.what).toBe('cancel')
  })
})
