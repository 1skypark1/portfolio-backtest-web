import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewayError, type Gateway, type ShownChange, type Status, type TargetState } from '../api/gateway'
import { SLOW_MS, createGatewaySession, type Phase } from '../api/gatewaySession'
import { createMemoryGateway } from '../api/memoryGateway'
import { markAsked, nextOrdinal, statusRead } from '../api/reads'
import { sessionOver } from '../api/sessionEnd'
import { changeMoved } from '../features/account/accountActions'
import { examples } from '../test-support/gatewayExamples'
import { beginAsk, cancelOnItsWay, dismissFailed, dismissOutcome, forgetFlight, offerHaltSender, readFlight, recordOutcome, requestCancel, requestHalt, signOutMark, waitingChange, wasCancelled } from './flight'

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

/** A gateway whose cancels answer when, and in the order, the test says. */
const heldCancels = () => {
  const sent: { take(): void; refuse(error: unknown): void }[] = []
  const gateway = {
    deletePendingTarget: () =>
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

function resetFlightWithFakeTimers() {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  forgetFlight()
}

describe('a halt made on the phone', () => {
  beforeEach(resetFlightWithFakeTimers)
  afterEach(vi.useRealTimers)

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

  it('keeps an accepted halt and an accepted cancel apart', async () => {
    const gw = held()
    const done = requestHalt(gw.gateway)
    gw.sent[0]!.take()
    await done
    await requestCancel({ deletePendingTarget: async () => {} }, CHANGE, () => true)
    expect(readFlight().halt).not.toBeNull()
    expect(readFlight().cancel?.change).toEqual(CHANGE)
    // A cancel is about the account that was open: it goes with the session. The halt stays.
    sessionOver()
    expect(readFlight().cancel).toBeNull()
    expect(readFlight().halt).not.toBeNull()
  })
})

describe('the other requests the menu waits for', () => {
  beforeEach(resetFlightWithFakeTimers)
  afterEach(vi.useRealTimers)

  it('forgets the older ones of a kind once one of them has done the thing', async () => {
    const gw = heldCancels()
    const first = requestCancel(gw.gateway, CHANGE, () => true)
    beginAsk('proposal')
    vi.advanceTimersByTime(SLOW_MS)
    const second = requestCancel(gw.gateway, CHANGE, () => true)
    gw.sent[1]!.take()
    await second
    expect(readFlight().asks.map((a) => a.what)).toEqual(['proposal'])
    gw.sent[0]!.refuse(lost())
    expect(await first).toBeNull()
    expect(readFlight().asks.map((a) => a.what)).toEqual(['proposal'])
  })

  it('says nothing of a log out that fails after the session has ended', () => {
    const early = signOutMark()
    beginAsk('logout')
    early('x')
    expect(readFlight().signOutFailed).toBe('x')
    const late = signOutMark()
    sessionOver()
    late('y')
    expect(readFlight()).toMatchObject({ signOutFailed: null, asks: [] })
  })

  it('are counted one by one, each slow from its own start', async () => {
    const gw = heldCancels()
    const logout = beginAsk('logout')
    vi.advanceTimersByTime(SLOW_MS / 2)
    const cancel = requestCancel(gw.gateway, CHANGE, () => true)
    vi.advanceTimersByTime(SLOW_MS / 2)
    expect(readFlight().asks.map((a) => [a.what, a.slow])).toEqual([
      ['logout', true],
      ['cancel', false],
    ])
    logout()
    expect(readFlight().asks.map((a) => a.what)).toEqual(['cancel'])
    gw.sent[0]!.take()
    await cancel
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

  const gone = () => false
  const refused = { deletePendingTarget: () => Promise.reject(lost()) }
  const taken = { deletePendingTarget: () => Promise.resolve() }

  it('is kept through the end of a session until it is put away', async () => {
    await requestCancel(refused, CHANGE, gone)
    const said = readFlight().outcomes
    expect(said).toMatchObject([{ what: 'cancel', ok: false }])
    sessionOver()
    expect(readFlight().outcomes).toEqual(said)
    dismissOutcome(said[0]!.id)
    expect(readFlight().outcomes).toEqual([])
  })

  it('a success puts away the earlier failures of its kind, and no other line', async () => {
    await requestCancel(refused, CHANGE, gone)
    recordOutcome({ what: 'proposal', ok: false, text: 'b' })
    await requestCancel(taken, CHANGE, gone)
    expect(readFlight().outcomes.map((o) => o.text)).toEqual(['b', '목표 변경을 취소했습니다.'])
  })

  it('an answer counts unless another request has done the thing', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const gw = heldCancels()
    const first = requestCancel(gw.gateway, CHANGE, gone)
    vi.advanceTimersByTime(SLOW_MS)
    const second = requestCancel(gw.gateway, CHANGE, gone)
    gw.sent[1]!.take()
    await second
    gw.sent[0]!.refuse(lost())
    await first
    expect(readFlight().outcomes.map((o) => o.text)).toEqual(['목표 변경을 취소했습니다.'])
    vi.useRealTimers()
  })

  it('a cancel is neither started nor ended from outside the module', () => {
    // For the typecheck: nothing here runs.
    const outside = () => {
      // @ts-expect-error a cancel starts only through requestCancel
      beginAsk('cancel')
      // @ts-expect-error and only the module says how one ended
      recordOutcome({ what: 'cancel', ok: true, text: '' })
    }
    expect(outside).toBeTypeOf('function')
  })
})

describe('the cancel of a waiting change', () => {
  beforeEach(resetFlightWithFakeTimers)
  afterEach(vi.useRealTimers)

  /** An open session on the memory gateway, and the change that waits there. */
  async function open() {
    const memory = createMemoryGateway(examples)
    let phase: Phase = { kind: 'checking' }
    const session = createGatewaySession(memory, (next) => (phase = next))
    await session.load()
    const target = markAsked(await session.gateway.getTarget(), nextOrdinal())
    const status = (): Status => {
      if (phase.kind !== 'authed') throw new Error(`no status: ${phase.kind}`)
      return phase.status
    }
    return { memory, session, gateway: session.gateway, target, shown: target.pending!, status, phase: () => phase }
  }
  type Open = Awaited<ReturnType<typeof open>>
  const cancel = (gateway: Gateway, shown: ShownChange, here = true) => requestCancel(gateway, shown, () => here)
  const sent = (gw: Open): number => gw.memory.calls.filter((call) => call === 'deletePendingTarget').length
  const waits = (gw: Open, target: TargetState | null = gw.target) => waitingChange(readFlight(), gw.status(), target)
  const again = (change: ShownChange): string => new Date(Date.parse(change.effectiveAt) + 1000).toISOString()

  it('is remembered once taken: neither the status nor a target from before it says that the change waits', async () => {
    const gw = await open()
    expect(waits(gw)).toMatchObject({ from: gw.shown.effectiveAt, view: gw.shown })
    expect(await cancel(gw.gateway, gw.shown)).toEqual({ ok: true })
    expect(readFlight()).toMatchObject({ asks: [], cancel: { unread: false }, outcomes: [] })
    expect(waits(gw)).toBeNull()
    expect(waits(gw, null)).toBeNull()
    gw.memory.failNext('getStatus', new GatewayError(500, 'x'))
    await gw.session.load({ keep: true })
    expect(readFlight().cancel).toMatchObject({ unread: true })
    expect(waits(gw)).toBeNull()
    await gw.session.load({ keep: true })
    expect(readFlight().cancel).toBeNull()
    // A target asked for before the cancel and answered only now.
    expect(waits(gw, markAsked({ ...gw.target }, nextOrdinal()))).toBeNull()
  })

  it('does not hide the same contents proposed again, nor another change the status names', async () => {
    const gw = await open()
    await cancel(gw.gateway, gw.shown)
    const next = { ...gw.shown, effectiveAt: again(gw.shown) }
    expect(waits(gw, markAsked({ ...gw.target, pending: next }, nextOrdinal()))).toMatchObject({ from: next.effectiveAt, view: next })
    gw.memory.setStatus({ targetPending: { effectiveAt: next.effectiveAt } })
    await gw.session.load()
    expect(waits(gw)).toMatchObject({ from: next.effectiveAt, view: null })
  })

  describe('on the screen of the target, which reads it as it opens', () => {
    const on = (gw: Open, target: TargetState | null, reading: boolean) => waitingChange(readFlight(), gw.status(), target, { reading })
    const none = (gw: Open) => ({ ...gw.target, pending: null })
    /** The status of this session, saying that nothing waits. */
    const statusSaysNone = async (gw: Open) => {
      gw.memory.setStatus({ targetPending: null })
      await gw.session.load()
    }

    it('takes what the target says over a status read after it, while the target is read again too', async () => {
      const gw = await open()
      await statusSaysNone(gw)
      expect(on(gw, gw.target, false)).toMatchObject({ from: gw.shown.effectiveAt, view: gw.shown })
      expect(on(gw, gw.target, true)).toMatchObject({ from: gw.shown.effectiveAt, view: gw.shown })
    })

    it.each(['before', 'after'])('a target asked for %s the status that says nothing waits holds, until it is being read again', async (when) => {
      const gw = await open()
      // Asked for before the status on the screen, or after it (`gw.target` was).
      const target = when === 'after' ? markAsked(none(gw), nextOrdinal()) : none(gw)
      if (when === 'before') {
        markAsked(target, nextOrdinal())
        await gw.session.load()
      }
      expect(on(gw, target, false)).toBeNull()
      expect(on(gw, target, true)).toMatchObject({ from: gw.status().targetPending!.effectiveAt, view: null })
    })

    it('says what the status says until there is a target', async () => {
      const gw = await open()
      expect(on(gw, null, true)).toMatchObject({ from: gw.status().targetPending!.effectiveAt, view: null })
      await statusSaysNone(gw)
      expect(on(gw, null, true)).toBeNull()
    })

    it('does not fill in from a status from before an accepted cancel', async () => {
      const gw = await open()
      await cancel(gw.gateway, gw.shown)
      expect(on(gw, gw.target, false)).toBeNull()
      expect(on(gw, gw.target, true)).toBeNull()
      expect(on(gw, null, true)).toBeNull()
    })
  })

  it.each([
    ['another change', true],
    ['none any more', false],
  ])('a refusal for %s says so, takes nothing away and has what waits read again', async (_name, waiting) => {
    const gw = await open()
    gw.memory.setTarget({ pending: waiting ? { ...gw.shown, effectiveAt: again(gw.shown) } : null })
    const before = readFlight().changeAnswered
    expect(await cancel(gw.gateway, gw.shown)).toEqual({ ok: false, message: changeMoved(waiting), moved: { waiting } })
    expect(readFlight()).toMatchObject({ asks: [], cancel: null, cancelled: [], outcomes: [] })
    expect(readFlight().changeAnswered).toBeGreaterThan(before)
    expect(waits(gw)).not.toBeNull()
  })

  it('a lost connection is said, and the change still waits', async () => {
    const gw = await open()
    gw.memory.failNext('deletePendingTarget', lost())
    const before = readFlight().changeAnswered
    expect(await cancel(gw.gateway, gw.shown)).toMatchObject({ ok: false, moved: null, message: expect.stringContaining('Mac에 연결하지 못했습니다') })
    expect(readFlight()).toMatchObject({ asks: [], cancel: null, outcomes: [], changeAnswered: before })
    expect(waits(gw)).not.toBeNull()
  })

  it('a 401 takes the screen away with the session, so how it ended is kept', async () => {
    const gw = await open()
    gw.memory.session = false
    expect(await cancel(gw.gateway, gw.shown)).toBeNull()
    expect(gw.phase()).toEqual({ kind: 'anon', expired: true })
    expect(readFlight().outcomes).toMatchObject([{ what: 'cancel', ok: false, text: '목표 변경을 취소하지 못했습니다. 로그인이 끝났습니다. 다시 로그인하세요.', ended: 'seen' }])
  })

  it('a 401 after its screen and session were put away is of no earlier login until a session was seen to end', async () => {
    const gw = await open()
    const hold = gw.memory.holdNext('deletePendingTarget')
    const done = cancel(gw.gateway, gw.shown, false)
    gw.session.dispose()
    gw.memory.session = false
    hold.release()
    expect(await done).toBeNull()
    expect(readFlight()).toMatchObject({ loggedOut: false, outcomes: [{ what: 'cancel', ok: false, ended: 'unseen' }] })
    sessionOver()
    expect(readFlight()).toMatchObject({ loggedOut: true, outcomes: [{ ended: 'seen' }] })
  })

  it('is not sent twice while only just sent, and again once slow; what the first says after the second was taken is nothing', async () => {
    const gw = await open()
    const first = gw.memory.holdNext('deletePendingTarget')
    const early = cancel(gw.gateway, gw.shown)
    expect(await cancel(gw.gateway, gw.shown)).toBeNull()
    expect(sent(gw)).toBe(1)
    vi.advanceTimersByTime(SLOW_MS)
    expect(readFlight().asks).toMatchObject([{ what: 'cancel', slow: true }])
    // It outlives the session, so it holds what names the change and not its weights.
    expect(Object.keys(readFlight().asks[0]!.change!).sort()).toEqual(['effectiveAt', 'targetHashPrefix'])
    expect(await cancel(gw.gateway, gw.shown)).toEqual({ ok: true })
    expect(sent(gw)).toBe(2)
    expect(readFlight().asks).toEqual([])
    first.release()
    // The gateway refuses it: nothing waits any more.
    expect(await early).toBeNull()
    expect(readFlight()).toMatchObject({ outcomes: [], cancel: {} })
  })

  it('a screen reads one answer: whether a cancel is on its way, is slow, and names the change on it', async () => {
    const gw = await open()
    const other = { ...gw.shown, effectiveAt: again(gw.shown) }
    expect(cancelOnItsWay(readFlight(), gw.shown)).toBeNull()
    beginAsk('logout')
    expect(cancelOnItsWay(readFlight(), gw.shown)).toBeNull()
    const hold = gw.memory.holdNext('deletePendingTarget')
    const done = cancel(gw.gateway, gw.shown)
    expect(cancelOnItsWay(readFlight(), gw.shown)).toEqual({ slow: false, shown: true })
    expect(cancelOnItsWay(readFlight(), other)).toEqual({ slow: false, shown: false })
    expect(cancelOnItsWay(readFlight(), null)).toEqual({ slow: false, shown: false })
    vi.advanceTimersByTime(SLOW_MS)
    expect(cancelOnItsWay(readFlight(), gw.shown)).toEqual({ slow: true, shown: true })
    expect(wasCancelled(readFlight(), gw.shown)).toBe(false)
    hold.release()
    await done
    expect(cancelOnItsWay(readFlight(), gw.shown)).toBeNull()
    expect(wasCancelled(readFlight(), gw.shown)).toBe(true)
    expect(wasCancelled(readFlight(), other)).toBe(false)
  })

  it('a failure counts only for the newest, and a success for any', async () => {
    const gw = await open()
    const held1 = gw.memory.holdNext('deletePendingTarget')
    const first = cancel(gw.gateway, gw.shown)
    vi.advanceTimersByTime(SLOW_MS)
    const held2 = gw.memory.holdNext('deletePendingTarget')
    const second = cancel(gw.gateway, gw.shown)
    vi.advanceTimersByTime(SLOW_MS)
    const held3 = gw.memory.holdNext('deletePendingTarget')
    const third = cancel(gw.gateway, gw.shown)
    gw.memory.failNext('deletePendingTarget', lost())
    held1.release()
    expect(await first).toBeNull()
    gw.memory.failNext('deletePendingTarget', lost())
    held3.release()
    expect(await third).toMatchObject({ ok: false })
    held2.release()
    expect(await second).toEqual({ ok: true })
    expect(waits(gw)).toBeNull()
  })

  it.each([
    ['another change waits', true],
    ['nothing waits', false],
  ])('a refusal because %s is still what is said when the newer request for the same change is lost', async (_name, waiting) => {
    const gw = await open()
    const held1 = gw.memory.holdNext('deletePendingTarget')
    const first = cancel(gw.gateway, gw.shown)
    vi.advanceTimersByTime(SLOW_MS)
    const held2 = gw.memory.holdNext('deletePendingTarget')
    const second = cancel(gw.gateway, gw.shown)
    gw.memory.setTarget({ pending: waiting ? { ...gw.shown, effectiveAt: again(gw.shown) } : null })
    held1.release()
    expect(await first).toBeNull()
    gw.memory.failNext('deletePendingTarget', lost())
    held2.release()
    expect(await second).toEqual({ ok: false, message: changeMoved(waiting), moved: { waiting } })
  })

  it('a refusal about one change is not what is said when the cancel of another is lost', async () => {
    const gw = await open()
    const next = { ...gw.shown, effectiveAt: again(gw.shown) }
    gw.memory.setTarget({ pending: next })
    expect(await cancel(gw.gateway, gw.shown)).toMatchObject({ moved: { waiting: true } })
    gw.memory.failNext('deletePendingTarget', lost())
    expect(await cancel(gw.gateway, next)).toMatchObject({ ok: false, moved: null, message: expect.stringContaining('Mac에 연결하지 못했습니다') })
  })

  it('one that was taken is slow once no status read sent after it has answered for long', async () => {
    const gw = await open()
    await cancel(gw.gateway, gw.shown)
    const hold = gw.memory.holdNext('getStatus')
    const reading = gw.session.load({ keep: true })
    vi.advanceTimersByTime(SLOW_MS - 1)
    expect(readFlight().cancel).toMatchObject({ slow: false, unread: false })
    vi.advanceTimersByTime(1)
    expect(readFlight().cancel).toMatchObject({ slow: true, unread: false })
    hold.release()
    await reading
    expect(readFlight().cancel).toBeNull()
  })

  it('one that was read back in time is not brought back by the wait for it', async () => {
    const gw = await open()
    await cancel(gw.gateway, gw.shown)
    await gw.session.load({ keep: true })
    vi.advanceTimersByTime(SLOW_MS)
    expect(readFlight().cancel).toBeNull()
  })

  it('a late answer about one change says nothing for a cancel of another', async () => {
    const gw = await open()
    const next = { ...gw.shown, effectiveAt: again(gw.shown) }
    // Both were taken; the answer to the first is held up on its way back.
    let arrive = (): void => {}
    const late = requestCancel({ deletePendingTarget: () => new Promise<void>((resolve) => (arrive = resolve)) }, gw.shown, () => true)
    vi.advanceTimersByTime(SLOW_MS)
    gw.memory.setTarget({ pending: next })
    const hold = gw.memory.holdNext('deletePendingTarget')
    const second = cancel(gw.gateway, next)
    arrive()
    expect(await late).toEqual({ ok: true })
    expect(readFlight().asks).toHaveLength(1)
    hold.release()
    expect(await second).toEqual({ ok: true })
    expect(readFlight().cancelled).toHaveLength(2)
  })

  it.each([
    ['taken', true, '목표 변경을 취소했습니다.'],
    ['refused', false, `목표 변경을 취소하지 못했습니다. ${changeMoved(false)}`],
  ])('one that is %s after its screen was left is said once, by the lines', async (_name, ok, text) => {
    const gw = await open()
    if (!ok) gw.memory.setTarget({ pending: null })
    let here = true
    const hold = gw.memory.holdNext('deletePendingTarget')
    const done = requestCancel(gw.gateway, gw.shown, () => here)
    here = false
    hold.release()
    expect(await done).toBeNull()
    expect(readFlight().outcomes).toMatchObject([{ what: 'cancel', ok, text }])
    // The line above says that it was taken; a status that then cannot be read does not say it a second time.
    if (ok) expect(readFlight().cancel).toMatchObject({ told: true })
  })

  it('a success puts away the earlier failures, whichever screen is there', async () => {
    const gw = await open()
    gw.memory.failNext('deletePendingTarget', lost())
    await cancel(gw.gateway, gw.shown, false)
    expect(readFlight().outcomes).toHaveLength(1)
    await cancel(gw.gateway, gw.shown)
    expect(readFlight().outcomes).toEqual([])
  })

  it('what was cancelled is forgotten with the session', async () => {
    const gw = await open()
    await cancel(gw.gateway, gw.shown)
    sessionOver()
    expect(readFlight()).toMatchObject({ cancel: null, cancelled: [] })
  })

  it('one taken after its session ended is said, and not remembered', async () => {
    const gw = await open()
    const hold = gw.memory.holdNext('deletePendingTarget')
    const done = cancel(gw.gateway, gw.shown)
    sessionOver()
    hold.release()
    expect(await done).toBeNull()
    expect(readFlight()).toMatchObject({ cancel: null, cancelled: [], outcomes: [{ ok: true, text: '목표 변경을 취소했습니다.' }] })
  })
})
