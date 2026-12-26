// The in-memory adapter against the canonical examples, and against the HTTP adapter: the two must say the same thing
// about the same example, and no example may carry a key the TS readers drop (a drift in either direction fails here).

import { afterEach, describe, expect, it, vi } from 'vitest'
import { examples, rawExamples } from '../test-support/gatewayExamples'
import { GatewayError, httpGateway, readers, type Gateway } from './gateway'
import { createMemoryGateway } from './memoryGateway'

afterEach(() => vi.unstubAllGlobals())

/** Every key path of a JSON value; array items share one path, so rows of different lengths compare. */
function keyPaths(v: unknown, prefix = ''): Set<string> {
  const out = new Set<string>()
  if (Array.isArray(v)) {
    for (const item of v) for (const k of keyPaths(item, `${prefix}[]`)) out.add(k)
  } else if (typeof v === 'object' && v !== null) {
    for (const [k, child] of Object.entries(v)) {
      out.add(`${prefix}.${k}`)
      for (const p of keyPaths(child, `${prefix}.${k}`)) out.add(p)
    }
  }
  return out
}

const cases: [string, () => unknown, unknown][] = [
  ['status', () => readers.status(rawExamples.status), rawExamples.status],
  ['account', () => readers.account(rawExamples.account), rawExamples.account],
  ['plans/current', () => readers.plan(rawExamples.plan), rawExamples.plan.plan],
  ['target', () => readers.target(rawExamples.target), rawExamples.target],
  ['fills/summary', () => readers.fills(rawExamples.fills), rawExamples.fills],
  ['contribution', () => readers.contribution(rawExamples.contribution), rawExamples.contribution],
  ['log', () => readers.log(rawExamples.log), rawExamples.log],
  ['life-plan', () => readers.lifePlan(rawExamples.lifePlan), rawExamples.lifePlan],
  ['life-plan (none)', () => readers.lifePlan(rawExamples.lifePlanNone), rawExamples.lifePlanNone],
]

describe('the readers and the canonical examples', () => {
  it.each(cases)('%s: the reader keeps every key of the example and invents none', (_name, read, example) => {
    const out = JSON.parse(JSON.stringify(read())) as unknown
    expect([...keyPaths(out)].sort()).toEqual([...keyPaths(example)].sort())
  })
})

describe('the memory adapter', () => {
  it('answers every read with what the example says', async () => {
    const gw = createMemoryGateway(examples)
    expect(await gw.getStatus()).toEqual(readers.status(rawExamples.status))
    expect(await gw.getAccount()).toEqual(readers.account(rawExamples.account))
    expect(await gw.getPlansCurrent()).toEqual(readers.plan(rawExamples.plan))
    expect(await gw.getTarget()).toEqual(readers.target(rawExamples.target))
    expect(await gw.getFillsSummary()).toEqual(readers.fills(rawExamples.fills))
    expect(await gw.getLog({})).toEqual(readers.log(rawExamples.log))
    expect((await gw.getContribution('25.00')).usd).toBe('25.00')
    expect(await gw.getPushKey()).toBe(rawExamples.pushKey.publicKey)
  })

  it('shows a halt and a cancelled target as the real gateway would', async () => {
    const gw = createMemoryGateway(examples)
    await gw.postHalt()
    expect((await gw.getStatus()).halted).toBe(true)
    await gw.deletePendingTarget((await gw.getTarget()).pending!)
    expect((await gw.getStatus()).targetPending).toBeNull()
    expect((await gw.getTarget()).pending).toBeNull()
  })

  it('cancels only the change it is told, as the real gateway does (#168)', async () => {
    const gw = createMemoryGateway(examples)
    const a = (await gw.getTarget()).pending!
    const again = { ...a, effectiveAt: '2000-01-07T14:30:00.000Z' }
    gw.setTarget({ pending: again })
    await expect(gw.deletePendingTarget(a)).rejects.toMatchObject({ status: 409, code: 'pending-changed' })
    expect((await gw.getTarget()).pending).toEqual(again)
    await gw.deletePendingTarget(again)
    await expect(gw.deletePendingTarget(again)).rejects.toMatchObject({ status: 409, code: 'nothing-pending' })
  })

  it('answers 401 SESSION_REQUIRED to everything but the open calls once the session is gone', async () => {
    const gw = createMemoryGateway(examples)
    gw.session = false
    await expect(gw.getStatus()).rejects.toMatchObject({ status: 401, code: 'SESSION_REQUIRED' })
    await expect(gw.postHalt()).rejects.toBeInstanceOf(GatewayError)
    await expect(gw.authOptions()).resolves.toBeDefined()
    await gw.authVerify({}, 'login')
    expect((await gw.getStatus()).halted).toBe(false)
  })

  it('answers 401 to a target signature without a session: a step-up belongs to an open one', async () => {
    const gw = createMemoryGateway(examples)
    gw.session = false
    await expect(gw.authVerify({}, 'target')).rejects.toMatchObject({ status: 401, code: 'SESSION_REQUIRED' })
  })
})

describe('the HTTP adapter on the same examples', () => {
  const routes: Record<string, unknown> = {
    '/api/v1/status': rawExamples.status,
    '/api/v1/account': rawExamples.account,
    '/api/v1/plans/current': rawExamples.plan,
    '/api/v1/target': rawExamples.target,
    '/api/v1/fills/summary': rawExamples.fills,
    '/api/v1/log': rawExamples.log,
  }

  it('reads the examples into the values the memory adapter returns', async () => {
    vi.stubGlobal('fetch', async (url: string) => new Response(JSON.stringify(routes[url]), { status: 200, headers: { 'content-type': 'application/json' } }))
    const memory = createMemoryGateway(examples)
    const both = async (gw: Gateway) => [await gw.getStatus(), await gw.getAccount(), await gw.getPlansCurrent(), await gw.getTarget(), await gw.getFillsSummary(), await gw.getLog({})]
    expect(await both(httpGateway)).toEqual(await both(memory))
  })
})
