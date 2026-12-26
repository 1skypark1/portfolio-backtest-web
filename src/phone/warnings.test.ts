import { beforeEach, describe, expect, it, vi } from 'vitest'
import { GatewayError, type Account, type Plan, type Status } from '../api/gateway'
import { applyRead, forgetWarnings, knownWarnings, noteRead, noteWarnings, readWarnings, shownWarnings, subscribeWarnings, warningsFrom, warningsMark } from './warnings'

const status = (halted: boolean) => ({ halted }) as Status
const plan = (state: string, funded: boolean) => ({ state, funded }) as Plan
const account = (stale: boolean) => ({ stale }) as Account

describe('warningsFrom', () => {
  it('says nothing when nothing is wrong or nothing is known', () => {
    expect(warningsFrom(status(false), plan('PROPOSED', true), account(false))).toEqual([])
    expect(warningsFrom(status(false), null, null)).toEqual([])
  })

  it('names the halt, the short of an open plan and the old values, in that order', () => {
    expect(warningsFrom(status(true), plan('PROPOSED', false), account(true))).toEqual(['halted', 'short', 'stale'])
    expect(warningsFrom(status(false), plan('SKIPPED', false), account(false)), 'a closed plan is not short any more').toEqual([])
  })
})

// The status is handed in, read by the menu's session (useMenuSession.ts): when that read fails or finds no session,
// nothing here is asked (e2e/phone-menu.spec.ts).
describe('readWarnings', () => {
  const down = () => Promise.reject(new GatewayError(500, 'HTTP_500'))
  const ok = {
    getPlansCurrent: () => Promise.resolve(plan('PROPOSED', true)),
    getAccount: () => Promise.resolve(account(false)),
  }
  const known = ['halted', 'short', 'stale'] as const

  it('keeps the halt when the plan and the account cannot be read', async () => {
    expect(await readWarnings({ getPlansCurrent: down, getAccount: down }, status(true))).toEqual(['halted'])
  })

  it('forgets it all when there is no session, whichever read says so', async () => {
    const out = () => Promise.reject(new GatewayError(401, 'SESSION_REQUIRED'))
    expect(await readWarnings({ ...ok, getPlansCurrent: out }, status(true), undefined, known)).toEqual([])
    expect(await readWarnings({ ...ok, getAccount: out }, status(true), undefined, known)).toEqual([])
  })

  it('keeps only the warning whose own read failed, and drops what the answers clear', async () => {
    expect(await readWarnings({ ...ok, getPlansCurrent: down }, status(false), undefined, known)).toEqual(['short'])
    expect(await readWarnings({ ...ok, getAccount: down }, status(false), undefined, known)).toEqual(['stale'])
    expect(await readWarnings(ok, status(false), undefined, known)).toEqual([])
    expect(await readWarnings({ ...ok, getPlansCurrent: () => Promise.resolve(null) }, status(false), undefined, ['short'])).toEqual([])
  })
})

describe('what the line knows', () => {
  beforeEach(() => forgetWarnings())

  it('takes what the home, a halt or a release say, one kind at a time', () => {
    const changed = vi.fn()
    const off = subscribeWarnings(changed)
    noteWarnings({ halted: true, stale: true })
    noteWarnings({ short: true })
    expect(knownWarnings()).toEqual(['halted', 'short', 'stale'])
    noteWarnings({ halted: false })
    expect(knownWarnings()).toEqual(['short', 'stale'])
    expect(changed).toHaveBeenCalledTimes(3)
    off()
  })

  it('is emptied when the session ends', () => {
    noteWarnings({ halted: true, short: true, stale: true })
    forgetWarnings()
    expect(knownWarnings()).toEqual([])
  })

  it('does not let a read that started earlier take back what was said since', () => {
    const mark = warningsMark()
    noteWarnings({ halted: true })
    applyRead(mark, ['stale'])
    expect(knownWarnings()).toEqual(['halted', 'stale'])
    applyRead(warningsMark(), [])
    expect(knownWarnings()).toEqual([])
  })

  it('takes a read of some kinds by the same order: what was said since stays, the other kinds are untouched', () => {
    noteWarnings({ halted: true, short: true })
    const mark = warningsMark()
    noteRead(mark, { halted: false, stale: true })
    expect(knownWarnings()).toEqual(['short', 'stale'])
    const earlier = warningsMark()
    noteWarnings({ halted: true })
    noteRead(earlier, { halted: false, stale: false })
    expect(knownWarnings()).toEqual(['halted', 'short'])
  })
})

describe('what the line says', () => {
  it('names no short of dollars while orders are halted: that plan is from before the halt', () => {
    expect(shownWarnings(['halted', 'short', 'stale'])).toEqual(['halted', 'stale'])
    expect(shownWarnings(['short', 'stale'])).toEqual(['short', 'stale'])
  })
})
