import { describe, expect, it } from 'vitest'
import { GatewayError } from '../api/gateway'
import { saidNow, saidWhile, type Reading, type Unread } from './homeSaid'

const lost = new GatewayError(0, 'network')
const HAS = { account: true, plan: true }
const settledOn = (unread: Unread) => saidNow(unread, {}, HAS)
const during = (before: Unread, unread: Unread, reading: Reading) => saidWhile(settledOn(before), saidNow(unread, reading, HAS), reading)

describe('what the home says of failed reads during a round', () => {
  it('never hides a failure of the status or the plan that is in, whatever was said before and whatever is still out', () => {
    const errors = [undefined, lost]
    for (const s of errors) for (const a of errors) for (const p of errors)
      for (const s2 of errors) for (const a2 of errors) for (const p2 of errors)
        for (const reading of [{}, { account: true }, { plan: true }, { status: true }, { status: true, account: true, plan: true }] as Reading[]) {
          const { unread } = during({ status: s, account: a, plan: p }, { status: s2, account: a2, plan: p2 }, reading)
          if (s2) expect(unread.status).toBe(lost)
          if (p2) expect(unread.plan).toBe(lost)
        }
  })

  it('keeps what was said until the status and the plan have answered', () => {
    const all = { status: lost, account: lost, plan: lost }
    expect(during(all, { plan: lost }, { account: true, plan: true })).toEqual({ unread: all, answered: false })
    expect(during(all, {}, { account: true })).toEqual({ unread: {}, answered: true })
  })

  it('does not call the Mac out of reach while what had answered is only being read again', () => {
    const out = { status: lost }
    expect(during(out, out, { status: true, account: true, plan: true }).answered).toBe(true)
    expect(during(out, out, { account: true, plan: true }).answered).toBe(true)
  })
})
