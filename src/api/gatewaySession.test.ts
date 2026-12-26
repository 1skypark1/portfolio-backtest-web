// The session module against the in-memory gateway: what ends a session, what only fails one action, and which answer
// is the late one. No React and no network; the screens only see the phases this reports.

import { describe, expect, it, vi } from 'vitest'
import { examples } from '../test-support/gatewayExamples'
import { GatewayError } from './gateway'
import { SESSION_ENDED_TEXT, SIGNATURE_REJECTED, errorText, createGatewaySession, type Phase } from './gatewaySession'
import { createMemoryGateway } from './memoryGateway'
import { askedAfter, markAsked, nextOrdinal } from './reads'
import { onSessionEnd } from './sessionEnd'

function setup() {
  const memory = createMemoryGateway(examples)
  const phases: Phase[] = []
  const session = createGatewaySession(memory, (p) => phases.push(p))
  const last = (): Phase | undefined => phases[phases.length - 1]
  return { memory, session, phases, last }
}

describe('opening', () => {
  it('reads the status and becomes signed in', async () => {
    const { session, last } = setup()
    await session.load()
    expect(last()).toMatchObject({ kind: 'authed', status: { halted: false } })
  })

  it('a 401 on the first read is the login screen, with no expiry notice', async () => {
    const { memory, session, last } = setup()
    memory.session = false
    await session.load()
    expect(last()).toEqual({ kind: 'anon', expired: false })
  })

  it('an unreachable gateway is an error, not a login screen', async () => {
    const { memory, session, last } = setup()
    memory.failNext('getStatus', new GatewayError(0, 'network'))
    await session.load()
    expect(last()).toMatchObject({ kind: 'error', error: { code: 'network' } })
  })
})

describe('a read that keeps the open session', () => {
  it('stands as older than what was asked for after it, also once a later read has failed', async () => {
    const { memory, session, last } = setup()
    await session.load()
    const status = (last() as Extract<Phase, { kind: 'authed' }>).status
    const later = markAsked({}, nextOrdinal())
    memory.failNext('getStatus', new GatewayError(0, 'network'))
    await session.load({ keep: true })
    expect(askedAfter(later, (last() as Extract<Phase, { kind: 'authed' }>).status)).toBe(true)
    expect(askedAfter(status, later)).toBe(false)
  })

  it('dates its failure by when it was asked, so that only an answer asked for later outranks it', async () => {
    const { memory, session, last } = setup()
    await session.load()
    const before = markAsked({}, nextOrdinal())
    memory.failNext('getStatus', new GatewayError(0, 'network'))
    await session.load({ keep: true })
    const failure = (last() as Extract<Phase, { kind: 'authed' }>).unread!
    expect(askedAfter(markAsked({}, nextOrdinal()), failure)).toBe(true)
    expect(askedAfter(before, failure)).toBe(false)
  })

  it('keeps the last status and says it was not read, then drops that once it is', async () => {
    const { memory, session, last } = setup()
    await session.load()
    memory.failNext('getStatus', new GatewayError(0, 'network'))
    await session.load({ keep: true })
    expect(last()).toMatchObject({ kind: 'authed', status: { halted: false }, unread: { code: 'network' } })
    await session.load({ keep: true })
    expect(last()).toEqual({ kind: 'authed', status: expect.anything() })
  })

  it('keeps nothing where there is nothing: with no status yet it is an error, and a 401 still ends the session', async () => {
    const { memory, session, last } = setup()
    memory.failNext('getStatus', new GatewayError(500, 'INTERNAL'))
    await session.load({ keep: true })
    expect(last()).toMatchObject({ kind: 'error' })
    await session.load()
    memory.session = false
    await session.load({ keep: true })
    expect(last()).toEqual({ kind: 'anon', expired: true })
  })
})

describe('an expired session (X5)', () => {
  it.each([
    ['halt', (s: ReturnType<typeof setup>['session']) => s.gateway.postHalt()],
    ['skip', (s: ReturnType<typeof setup>['session']) => s.gateway.postSkip('0')],
    ['cancel a waiting target', (s: ReturnType<typeof setup>['session']) => s.gateway.deletePendingTarget({ targetHashPrefix: '00000001', effectiveAt: '2000-01-06T14:30:00.000Z' })],
    ['propose a target', (s: ReturnType<typeof setup>['session']) => s.gateway.postTarget({ assets: [], rule: { kind: 'none' }, cooldownHours: 0 })],
    ['compute extra funds', (s: ReturnType<typeof setup>['session']) => s.gateway.getContribution('10.00')],
    ['read the target', (s: ReturnType<typeof setup>['session']) => s.gateway.getTarget()],
    ['read the account', (s: ReturnType<typeof setup>['session']) => s.gateway.getAccount()],
  ])('%s sends the owner to the login screen with a notice', async (_name, act) => {
    const { memory, session, last } = setup()
    await session.load()
    memory.session = false
    await expect(act(session)).rejects.toMatchObject({ status: 401 })
    expect(last()).toEqual({ kind: 'anon', expired: true })
  })

  it('a status read that finds the session gone also says it ended', async () => {
    const { memory, session, last } = setup()
    await session.load()
    memory.session = false
    await session.load()
    expect(last()).toEqual({ kind: 'anon', expired: true })
  })

  it('a failure that is not a 401 leaves the session where it was', async () => {
    const { memory, session, last } = setup()
    await session.load()
    memory.failNext('postHalt', new GatewayError(500, 'INTERNAL'))
    await expect(session.gateway.postHalt()).rejects.toMatchObject({ code: 'INTERNAL' })
    expect(last()).toMatchObject({ kind: 'authed' })
  })
})

describe('the passkey signature for a target change', () => {
  it('a 401 on it is one rejected signature: the action fails, the session stays, the sentence says so', async () => {
    const { memory, session, last } = setup()
    await session.load()
    memory.failNext('authVerify', new GatewayError(401, 'SESSION_REQUIRED'))
    const failure = await session.gateway.authVerify({}, 'target').catch((e: unknown) => e)
    expect(failure).toBeInstanceOf(GatewayError)
    expect(errorText(failure)).toContain('패스키 서명이 받아들여지지 않았습니다')
    expect(last()).toMatchObject({ kind: 'authed' })
  })
})

describe('the passkey signature, when the session is already gone (#26)', () => {
  // The gateway answers a target signature with a plain 401 SESSION_REQUIRED both for a rejected signature and for a
  // session that has ended. The session module tells them apart by reading the status once more.
  it('a 401 on it with the session gone ends the session, not a signature', async () => {
    const { memory, session, last } = setup()
    await session.load()
    memory.session = false
    const failure = await session.gateway.authVerify({}, 'target').catch((e: unknown) => e)
    expect(failure).toMatchObject({ status: 401, code: 'SESSION_REQUIRED' })
    expect(errorText(failure)).toBe(SESSION_ENDED_TEXT)
    expect(last()).toEqual({ kind: 'anon', expired: true })
  })

  it('reads the status again only to tell the two apart, and does not report it', async () => {
    const { memory, session, phases } = setup()
    await session.load()
    const before = phases.length
    memory.failNext('authVerify', new GatewayError(401, 'SESSION_REQUIRED'))
    await session.gateway.authVerify({}, 'target').catch(() => undefined)
    expect(memory.calls.filter((c) => c === 'getStatus')).toHaveLength(2)
    expect(phases.length).toBe(before)
  })

  it('a status read that fails some other way keeps the session and reports the signature', async () => {
    const { memory, session, last } = setup()
    await session.load()
    memory.failNext('authVerify', new GatewayError(401, 'SESSION_REQUIRED'))
    memory.failNext('getStatus', new GatewayError(0, 'network'))
    const failure = await session.gateway.authVerify({}, 'target').catch((e: unknown) => e)
    expect(failure).toMatchObject({ code: SIGNATURE_REJECTED })
    expect(last()).toMatchObject({ kind: 'authed' })
  })

  it('says nothing when the screen goes while the status is being read again', async () => {
    const { memory, session, phases } = setup()
    await session.load()
    const before = phases.length
    memory.failNext('authVerify', new GatewayError(401, 'SESSION_REQUIRED'))
    const hold = memory.holdNext('getStatus')
    const pending = session.gateway.authVerify({}, 'target').catch((e: unknown) => e)
    await Promise.resolve()
    memory.session = false
    session.dispose()
    hold.release()
    expect(await pending).toMatchObject({ status: 401 })
    expect(phases.length).toBe(before)
  })

  it('a login signature is never read this way', async () => {
    const { memory, session } = setup()
    await session.load()
    memory.failNext('authVerify', new GatewayError(401, 'SESSION_REQUIRED'))
    await session.gateway.authVerify({}, 'login').catch(() => undefined)
    expect(memory.calls.filter((c) => c === 'getStatus')).toHaveLength(1)
  })
})

describe('signing out', () => {
  it('ends the session without an expiry notice, also when the gateway no longer knows it', async () => {
    const { memory, session, last } = setup()
    await session.load()
    memory.session = false
    await session.signOut()
    expect(last()).toEqual({ kind: 'anon', expired: false })
  })
})

describe('word that a session is over', () => {
  const listening = () => {
    const heard = vi.fn()
    return { heard, stop: onSessionEnd(heard) }
  }

  it('is given by a sign out that was taken, and not by one that failed', async () => {
    const { memory, session } = setup()
    await session.load()
    const { heard, stop } = listening()
    memory.failNext('logout', new GatewayError(500, 'broken'))
    await expect(session.signOut()).rejects.toThrow()
    expect(heard).not.toHaveBeenCalled()
    await session.signOut()
    expect(heard).toHaveBeenCalledTimes(1)
    stop()
  })

  it('is given by a 401 on a call of the open session and on a status read', async () => {
    const { memory, session } = setup()
    await session.load()
    const { heard, stop } = listening()
    memory.session = false
    await expect(session.gateway.getAccount()).rejects.toThrow()
    expect(heard).toHaveBeenCalledTimes(1)
    await session.load()
    expect(heard).toHaveBeenCalledTimes(2)
    stop()
    await session.load()
    expect(heard).toHaveBeenCalledTimes(2)
  })
})

describe('late answers', () => {
  it('a read that comes back after a newer read does not overwrite it', async () => {
    const { memory, session, last } = setup()
    const slow = memory.holdNext('getStatus')
    const first = session.load()
    memory.setStatus({ liveOrders: 7 })
    await session.load()
    slow.release()
    await first
    expect(last()).toMatchObject({ kind: 'authed', status: { liveOrders: 7 } })
  })

  it('nothing is reported after dispose', async () => {
    const { memory, session, phases } = setup()
    const slow = memory.holdNext('getStatus')
    const pending = session.load()
    session.dispose()
    slow.release()
    await pending
    expect(phases).toEqual([])
  })

  it('a 401 that belongs to a session already over does not sign out the next one', async () => {
    const { memory, session, last } = setup()
    await session.load()
    const slow = memory.holdNext('getAccount')
    const old = session.gateway.getAccount().catch(() => undefined)
    // the session ends through another call, and the owner signs in again
    memory.session = false
    await session.gateway.getFillsSummary().catch(() => undefined)
    expect(last()).toEqual({ kind: 'anon', expired: true })
    memory.session = true
    await session.load()
    expect(last()).toMatchObject({ kind: 'authed' })
    // only now does the old request get its answer, from the old session
    memory.session = false
    slow.release()
    await old
    expect(last()).toMatchObject({ kind: 'authed' })
  })
})

describe('error sentences', () => {
  it('turns the gateway words into one Korean line each', () => {
    expect(errorText(new GatewayError(0, 'network'))).toContain('Tailscale')
    expect(errorText(new GatewayError(200, 'bad_response'))).toContain('읽지 못했습니다')
    expect(errorText(new GatewayError(429, 'RATE_LIMITED'))).toContain('잠시')
    expect(errorText(new GatewayError(500, 'INTERNAL'))).toBe('Mac이 오류를 돌려주었습니다(INTERNAL).')
    expect(errorText(new Error('x'))).toBe('예기치 않은 오류가 났습니다.')
  })

  it('says Mac, and says the same of a proxy with nothing behind it as of no answer (the home titles both so)', () => {
    const down = 'Mac에 연결하지 못했습니다. Tailscale 연결과 Mac이 켜져 있는지 확인하세요.'
    expect(errorText(new GatewayError(0, 'network'))).toBe(down)
    expect(errorText(new GatewayError(502, 'HTTP_502'))).toBe(down)
    expect(errorText(new GatewayError(200, 'bad_response'))).toBe('Mac의 답을 읽지 못했습니다. 이 주소가 Mac의 서비스를 가리키는지 확인하세요.')
  })
})
