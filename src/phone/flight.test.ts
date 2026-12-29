import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewayError, type Status } from '../api/gateway'
import { SLOW_MS } from '../api/gatewaySession'
import { nextOrdinal, statusRead } from '../api/reads'
import { sessionOver } from '../api/sessionEnd'
import { beginAsk, dismissFailed, dismissOutcome, forgetFlight, offerHaltSender, readFlight, recordCancelled, recordOutcome, requestHalt, resendHalt, settleAsks, signOutMark } from './flight'

/** A gateway whose halts answer when, and in the order, the test says. */
const held = () => {
  const sent: { take(): void; refuse(error: unknown): void }[] = []
  const gateway = {
    postHalt: () =>
      new Promise<void>((resolve, reject) => {
        sent.push({ take: () => resolve(), refuse: reject })
      }),
  }
  return { gateway, sent }
}

const read = (halted: boolean): Status => ({ halted }) as Status
const lost = () => new GatewayError(0, 'network')
const CHANGE = { targetHashPrefix: 'abcd', effectiveAt: '2000-01-06T14:30:00.000Z' }
const settled = () => new Promise<void>((resolve) => queueMicrotask(resolve))

describe('a halt made on the phone', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    forgetFlight()
  })
  afterEach(() => vi.useRealTimers())

  it('is kept as accepted until a status read sent after the answer says otherwise', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    expect(readFlight().sending).toMatchObject({ slow: false })
    const before = nextOrdinal()
    gw.sent[0]!.take()
    await done
    expect(readFlight()).toMatchObject({ sending: null, halt: { unread: false }, failed: null })
    // A read sent before the answer says nothing about it, whenever it arrives.
    statusRead(before, read(false))
    expect(readFlight().halt).not.toBeNull()
    statusRead(nextOrdinal(), read(true))
    expect(readFlight().halt).toBeNull()
  })

  it('says a later read that failed, and only one sent after the answer', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    const before = nextOrdinal()
    gw.sent[0]!.take()
    await done
    statusRead(before, null)
    expect(readFlight().halt).toMatchObject({ unread: false })
    statusRead(nextOrdinal(), null)
    expect(readFlight().halt).toMatchObject({ unread: true })
  })

  it('is not sent twice while the answer is only just awaited, and again once it is slow', async () => {
    const gw = held()
    void requestHalt(gw.gateway)
    void requestHalt(gw.gateway)
    expect(gw.sent).toHaveLength(1)
    vi.advanceTimersByTime(SLOW_MS - 1)
    expect(readFlight().sending?.slow).toBe(false)
    vi.advanceTimersByTime(1)
    expect(readFlight().sending?.slow).toBe(true)
    void requestHalt(gw.gateway)
    expect(gw.sent).toHaveLength(2)
    // The second one is waited for from its own start.
    expect(readFlight().sending?.slow).toBe(false)
  })

  /** Two halts on their way: the first went slow and was sent again. */
  const two = () => {
    const gw = held()
    const first = requestHalt(gw.gateway)
    vi.advanceTimersByTime(SLOW_MS)
    const second = requestHalt(gw.gateway)
    return { first, second, sent: gw.sent }
  }

  it('keeps a success over a failure of an earlier request that arrives late', async () => {
    const { first, second, sent } = two()
    sent[1]!.take()
    await second
    sent[0]!.refuse(lost())
    await first
    expect(readFlight()).toMatchObject({ sending: null, halt: {}, failed: null })
  })

  it('keeps a success over a failure of a later request', async () => {
    const { first, second, sent } = two()
    sent[0]!.take()
    await first
    expect(readFlight()).toMatchObject({ sending: null, halt: {} })
    statusRead(nextOrdinal(), read(true))
    sent[1]!.refuse(lost())
    await second
    expect(readFlight().failed).toBeNull()
  })

  it('does not stay sending when a request sent after an acceptance fails', async () => {
    const gw = held()
    const first = requestHalt(gw.gateway)
    gw.sent[0]!.take()
    await first
    const again = requestHalt(gw.gateway)
    gw.sent[1]!.refuse(lost())
    await again
    expect(readFlight()).toMatchObject({ sending: null, halt: {}, failed: null })
  })

  it('says nothing about an earlier request that failed while a later one is still on its way', async () => {
    const { first, sent } = two()
    sent[0]!.refuse(lost())
    await first
    expect(readFlight()).toMatchObject({ sending: {}, failed: null })
  })

  it('counts a success that arrives after the newest request failed', async () => {
    const { first, second, sent } = two()
    sent[1]!.refuse(lost())
    await second
    expect(readFlight()).toMatchObject({ sending: null, failed: { ended: false } })
    sent[0]!.take()
    await first
    expect(readFlight()).toMatchObject({ halt: {}, failed: null })
  })

  it('keeps why it failed until that is put away', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    gw.sent[0]!.refuse(lost())
    await done
    expect(readFlight().failed?.message).toContain('Mac에 연결하지 못했습니다')
    expect(readFlight().halt).toBeNull()
    dismissFailed()
    expect(readFlight().failed).toBeNull()
  })

  it('forgets a failure once a later status says orders are halted', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    const before = nextOrdinal()
    gw.sent[0]!.refuse(lost())
    await done
    statusRead(before, read(true))
    statusRead(nextOrdinal(), read(false))
    expect(readFlight().failed).not.toBeNull()
    statusRead(nextOrdinal(), read(true))
    expect(readFlight().failed).toBeNull()
  })

  it('drops the failure of a request a later read already found in force', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    statusRead(nextOrdinal(), read(true))
    expect(readFlight().sending).toBeNull()
    gw.sent[0]!.refuse(lost())
    await done
    expect(readFlight().failed).toBeNull()
  })

  it('says a halt refused because the session ended, though the session was forgotten first', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    // What the guarded gateway does with a 401 before the caller hears of it.
    sessionOver()
    await settled()
    gw.sent[0]!.refuse(new GatewayError(401, 'SESSION_REQUIRED'))
    await done
    expect(readFlight().failed).toMatchObject({ ended: true, message: '정지하지 못했습니다. 로그인이 끝났습니다. 다시 로그인한 뒤 정지하세요.' })
    sessionOver()
    expect(readFlight().failed?.ended).toBe(true)
  })

  it('keeps a halt on its way, and one that was taken, when the session ends', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    sessionOver()
    expect(readFlight().sending).not.toBeNull()
    gw.sent[0]!.take()
    await done
    expect(readFlight().halt).not.toBeNull()
    sessionOver()
    // No status can be read without a session: what was taken is still said.
    expect(readFlight().halt).toMatchObject({ unread: true })
  })

  it('aborts a hung prior halt before sending a retry', () => {
    const signals: (AbortSignal | undefined)[] = []
    const gateway = {
      postHalt: (signal?: AbortSignal) => {
        signals.push(signal)
        return new Promise<void>(() => {})
      },
    }
    offerHaltSender(gateway)
    void requestHalt(gateway)
    expect(signals).toHaveLength(1)
    expect(signals[0]?.aborted).toBe(false)
    vi.advanceTimersByTime(SLOW_MS)
    expect(readFlight().sending?.slow).toBe(true)
    resendHalt()
    expect(signals).toHaveLength(2)
    expect(signals[0]?.aborted).toBe(true)
    expect(signals[1]?.aborted).toBe(false)
  })

  it('keeps an accepted halt and an accepted cancel apart', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    gw.sent[0]!.take()
    await done
    recordCancelled(CHANGE)
    expect(readFlight().halt).not.toBeNull()
    expect(readFlight().cancel?.change).toEqual(CHANGE)
    // A cancel is about the account that was open: it goes with the session. The halt stays.
    sessionOver()
    expect(readFlight().cancel).toBeNull()
    expect(readFlight().halt).not.toBeNull()
  })
})

describe('the other requests the menu waits for', () => {
  it('forgets the older ones of a kind once one of them has done the thing', () => {
    forgetFlight()
    const first = beginAsk('cancel')
    beginAsk('proposal')
    settleAsks('cancel')
    expect(readFlight().asks.map((a) => a.what)).toEqual(['proposal'])
    first()
    expect(readFlight().asks.map((a) => a.what)).toEqual(['proposal'])
  })

  it('says nothing of a log out that fails after the session has ended', () => {
    forgetFlight()
    const early = signOutMark()
    beginAsk('logout')
    early('x')
    expect(readFlight().signOutFailed).toBe('x')
    const late = signOutMark()
    sessionOver()
    late('y')
    expect(readFlight()).toMatchObject({ signOutFailed: null, asks: [] })
  })

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    forgetFlight()
  })
  afterEach(() => vi.useRealTimers())

  it('are counted one by one, each slow from its own start', () => {
    const logout = beginAsk('logout')
    vi.advanceTimersByTime(SLOW_MS / 2)
    const cancel = beginAsk('cancel')
    vi.advanceTimersByTime(SLOW_MS / 2)
    expect(readFlight().asks.map((a) => [a.what, a.slow])).toEqual([
      ['logout', true],
      ['cancel', false],
    ])
    logout()
    expect(readFlight().asks.map((a) => a.what)).toEqual(['cancel'])
    cancel()
    expect(readFlight().asks).toEqual([])
  })
})

describe('whether there is a login', () => {
  beforeEach(() => forgetFlight())

  it('is in doubt only after a session ended, and until one is seen again', () => {
    expect(readFlight().loggedOut).toBe(false)
    sessionOver()
    expect(readFlight().loggedOut).toBe(true)
    statusRead(nextOrdinal(), null)
    expect(readFlight().loggedOut).toBe(true)
    statusRead(nextOrdinal(), read(false))
    expect(readFlight().loggedOut).toBe(false)
    sessionOver()
    offerHaltSender(held().gateway)()
    expect(readFlight().loggedOut).toBe(false)
  })

  it('is not restored by a halt that was accepted after its session ended', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    sessionOver()
    gw.sent[0]!.take()
    await done
    expect(readFlight()).toMatchObject({ loggedOut: true, halt: { unread: false } })
  })
})

describe('how a request that was left ended', () => {
  beforeEach(() => forgetFlight())

  it('is kept through the end of a session until it is put away', () => {
    recordOutcome({ what: 'cancel', ok: false, text: 'a' })
    sessionOver()
    expect(readFlight().outcomes.map((o) => o.text)).toEqual(['a'])
    dismissOutcome(readFlight().outcomes[0]!.id)
    expect(readFlight().outcomes).toEqual([])
  })

  it('a success puts away the earlier failures of its kind, and no other line', () => {
    recordOutcome({ what: 'cancel', ok: false, text: 'a' })
    recordOutcome({ what: 'proposal', ok: false, text: 'b' })
    recordOutcome({ what: 'cancel', ok: true, text: 'c' })
    expect(readFlight().outcomes.map((o) => o.text)).toEqual(['b', 'c'])
  })

  it('an answer counts unless another request has done the thing', () => {
    const first = beginAsk('cancel')
    const second = beginAsk('cancel')
    expect(second()).toBe(true)
    settleAsks('cancel')
    expect(first()).toBe(false)
  })
})
