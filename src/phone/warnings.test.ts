import { describe, expect, it, vi } from 'vitest'
import { GatewayError, type Account, type Plan, type Status } from '../api/gateway'
import { readWarnings, warningsFrom } from './warnings'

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

describe('readWarnings', () => {
  it('asks for nothing else when the status cannot be read (no session, no gateway)', async () => {
    const gateway = { getStatus: () => Promise.reject(new GatewayError(401, 'SESSION_REQUIRED')), getPlansCurrent: vi.fn(), getAccount: vi.fn() }
    expect(await readWarnings(gateway)).toEqual([])
    expect(gateway.getPlansCurrent).not.toHaveBeenCalled()
    expect(gateway.getAccount).not.toHaveBeenCalled()
  })

  it('keeps the halt when the plan and the account cannot be read', async () => {
    const down = () => Promise.reject(new GatewayError(500, 'HTTP_500'))
    expect(await readWarnings({ getStatus: () => Promise.resolve(status(true)), getPlansCurrent: down, getAccount: down })).toEqual(['halted'])
  })

  const down = () => Promise.reject(new GatewayError(500, 'HTTP_500'))
  const offline = () => Promise.reject(new GatewayError(0, 'network'))
  const ok = {
    getStatus: () => Promise.resolve(status(false)),
    getPlansCurrent: () => Promise.resolve(plan('PROPOSED', true)),
    getAccount: () => Promise.resolve(account(false)),
  }
  const known = ['halted', 'short', 'stale'] as const

  it('keeps what it knew when the status read fails for any reason but no session', async () => {
    for (const failing of [down, offline]) expect(await readWarnings({ ...ok, getStatus: failing }, undefined, known)).toEqual(known)
  })

  it('forgets it all when there is no session, whichever read says so', async () => {
    const out = () => Promise.reject(new GatewayError(401, 'SESSION_REQUIRED'))
    expect(await readWarnings({ ...ok, getStatus: out }, undefined, known)).toEqual([])
    expect(await readWarnings({ ...ok, getPlansCurrent: out }, undefined, known)).toEqual([])
    expect(await readWarnings({ ...ok, getAccount: out }, undefined, known)).toEqual([])
  })

  it('keeps only the warning whose own read failed, and drops what the answers clear', async () => {
    expect(await readWarnings({ ...ok, getPlansCurrent: down }, undefined, known)).toEqual(['short'])
    expect(await readWarnings({ ...ok, getAccount: down }, undefined, known)).toEqual(['stale'])
    expect(await readWarnings(ok, undefined, known)).toEqual([])
    expect(await readWarnings({ ...ok, getPlansCurrent: () => Promise.resolve(null) }, undefined, ['short'])).toEqual([])
  })
})
