import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_TIMEOUT_MS,
  GatewayError,
  deletePendingTarget,
  getAccount,
  getContribution,
  getLog,
  getFillsSummary,
  getPlansCurrent,
  getPushKey,
  getStatus,
  getTarget,
  postHalt,
  postSkip,
  postSubscribe,
  postTarget,
  enrollVerify,
  authVerify,
  deleteLifePlan,
  getLifePlan,
  putLifePlan,
} from './gateway'

const status = {
  mode: 'readOnly', liveOrders: 0, halted: false, haltCodes: [], haltedAt: null, haltedBy: null,
  lastSnapshotAt: '2000-01-03T14:30:00.000Z', quoteAgeSec: 5, nextCheckAt: '2000-01-04T14:30:00.000Z',
  ledger: { chainOk: true, headSeq: 1, headHashPrefix: '00000000', lastReconcileAt: '2000-01-03T14:30:00.000Z', reconcileOk: true },
  targetPending: { effectiveAt: '2000-01-10T00:00:00.000Z' },
}

interface Call {
  url: string
  init: RequestInit
}

function stub(respond: (call: Call) => Response | Promise<Response>): Call[] {
  const calls: Call[] = []
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const call = { url, init }
    calls.push(call)
    return respond(call)
  })
  return calls
}

const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
const header = (call: Call, name: string): string | null => new Headers(call.init.headers).get(name)

afterEach(() => vi.unstubAllGlobals())

describe('the account', () => {
  const account = { asOf: null, stale: true, totalUsd: '0.00', totalKrw: '0.00', fxUsdKrw: '0.00', cashUsd: '0.00', cashKrw: '0.00', positions: [], curve: [] }

  it('reads whether its rule has a band, and an answer older than that field (#207)', async () => {
    stub(() => json({ ...account, bandRule: false }))
    expect((await getAccount()).bandRule).toBe(false)
    stub(() => json(account))
    expect(await getAccount()).toEqual(account)
    stub(() => json({ ...account, bandRule: 'yes' }))
    await expect(getAccount()).rejects.toThrow(GatewayError)
  })
})

describe('requests', () => {
  it('reads with a relative URL, the same-origin cookie and no cache', async () => {
    const calls = stub(() => json(status))
    const out = await getStatus()
    expect(out.halted).toBe(false)
    expect(out.targetPending?.effectiveAt).toBe('2000-01-10T00:00:00.000Z')
    expect(calls[0]!.url).toBe('/api/v1/status')
    expect(calls[0]!.init.credentials).toBe('same-origin')
    expect(calls[0]!.init.cache).toBe('no-store')
  })

  it('marks every state change with X-PBL-Request: 1', async () => {
    const calls = stub(() => new Response(null, { status: 204 }))
    await postHalt()
    await postSkip('01ABC')
    await deletePendingTarget({ targetHashPrefix: '0000000a', effectiveAt: '2000-01-06T14:30:00.000Z' })
    await postSubscribe({ endpoint: 'https://push.test/x', keys: { p256dh: 'a', auth: 'b' } })
    await authVerify({ id: 'x' }, 'login')
    await enrollVerify('abc', { id: 'x' })
    expect(calls.map((c) => `${c.init.method} ${c.url}`)).toEqual([
      'POST /api/v1/halt',
      'POST /api/v1/plans/01ABC/skip',
      'DELETE /api/v1/target/pending?targetHashPrefix=0000000a&effectiveAt=2000-01-06T14%3A30%3A00.000Z',
      'POST /api/v1/push/subscribe',
      'POST /api/v1/auth/verify',
      'POST /api/v1/enroll/verify',
    ])
    for (const c of calls) {
      expect(header(c, 'X-PBL-Request')).toBe('1')
      expect(c.init.credentials).toBe('same-origin')
      expect(c.url.startsWith('/')).toBe(true)
    }
  })

  it('sends the login purpose and the enrollment code in the body the gateway reads', async () => {
    const calls = stub(() => new Response(null, { status: 204 }))
    await authVerify({ id: 'x' }, 'target')
    await authVerify({ id: 'x' }, 'login')
    await enrollVerify('c0de', { id: 'y' })
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({ credential: { id: 'x' }, purpose: 'target' })
    expect(JSON.parse(calls[1]!.init.body as string)).toEqual({ credential: { id: 'x' } })
    expect(JSON.parse(calls[2]!.init.body as string)).toEqual({ code: 'c0de', credential: { id: 'y' } })
    expect(header(calls[0]!, 'Content-Type')).toBe('application/json')
  })

  it('encodes the path pieces it is given', async () => {
    const calls = stub((c) => (c.url.includes('contribution') ? json({ usd: '10', asOf: null, legs: [], leftUsd: '10' }) : json({ items: [], next: null })))
    await getContribution('10.50')
    await getLog({ kind: 'PLAN_STATE', before: 40 })
    await getLog({})
    expect(calls.map((c) => c.url)).toEqual(['/api/v1/contribution?usd=10.50', '/api/v1/log?kind=PLAN_STATE&before=40', '/api/v1/log'])
    await postSkip('a/b?c').catch(() => {})
    expect(calls[3]!.url).toBe('/api/v1/plans/a%2Fb%3Fc/skip')
  })

  it('reads the close-price differences when the gateway has them and leaves them out when it has not', async () => {
    stub((c) =>
      c.url.includes('fills')
        ? json({ count: 2, since: '2000-01-03', meanDiffPct: 0.1, meanCloseDiffPct: -0.2, assumedSlipPct: 1 })
        : json({ items: [{ seq: 2, at: 'a', kind: 'FILL_OBSERVED', code: 'OK', diffPct: 0.1, closeDiffPct: 0.3 }, { seq: 1, at: 'a', kind: 'FILL_OBSERVED', code: 'OK', diffPct: 0.1 }], next: null }),
    )
    const page = await getLog({})
    expect(page.items[0]!.closeDiffPct).toBe(0.3)
    expect('closeDiffPct' in page.items[1]!).toBe(false)
    expect((await getFillsSummary()).meanCloseDiffPct).toBe(-0.2)
    stub(() => json({ count: 0, since: '2000-01-03', meanDiffPct: 0, assumedSlipPct: 1 }))
    expect('meanCloseDiffPct' in (await getFillsSummary())).toBe(false)
  })

  it('posts a target and reads the effective time', async () => {
    const calls = stub(() => json({ effectiveAt: '2000-01-10T00:00:00.000Z' }))
    const out = await postTarget({ assets: [{ symbol: 'AAA', weightBp: 10000 }], rule: { kind: 'none' }, cooldownHours: 72 })
    expect(out.effectiveAt).toBe('2000-01-10T00:00:00.000Z')
    expect(JSON.parse(calls[0]!.init.body as string).cooldownHours).toBe(72)
  })

  it('reads the push key', async () => {
    stub(() => json({ publicKey: 'BAAA' }))
    expect(await getPushKey()).toBe('BAAA')
  })
})

describe('the target view', () => {
  const view = {
    assets: [{ symbol: 'AAA', weightBp: 6000, lowerBp: 5000, upperBp: 7000 }, { symbol: 'BBB', weightBp: 4000 }],
    rule: { kind: 'band', bandBp: 500, policy: 'full' },
    cooldownHours: 72,
    targetHashPrefix: '00000000',
    effectiveAt: '2000-01-03T14:30:00.000Z',
  }

  it('reads the current and the waiting target with their rule and limits', async () => {
    stub(() => json({ current: view, pending: { ...view, proposedAt: '2000-01-03T14:30:00.000Z', effectiveAt: '2000-01-06T14:30:00.000Z' } }))
    const out = await getTarget()
    expect(out.current?.assets[0]).toEqual({ symbol: 'AAA', weightBp: 6000, lowerBp: 5000, upperBp: 7000 })
    expect(out.current?.assets[1]).toEqual({ symbol: 'BBB', weightBp: 4000 })
    expect(out.current?.rule).toEqual({ kind: 'band', bandBp: 500, policy: 'full' })
    expect(out.current?.cooldownHours).toBe(72)
    expect(out.pending?.proposedAt).toBe('2000-01-03T14:30:00.000Z')
    expect(out.pending?.effectiveAt).toBe('2000-01-06T14:30:00.000Z')
  })

  it('reads a ledger with no target yet as nulls', async () => {
    stub(() => json({ current: null, pending: null }))
    expect(await getTarget()).toEqual({ current: null, pending: null })
  })

  it('reads every rule kind and refuses one it does not know', async () => {
    for (const rule of [{ kind: 'none' }, { kind: 'calendar', period: 'monthly' }, { kind: 'interval', months: 3, startMonth: '2000-01' }, { kind: 'composite', bandBp: 250, policy: 'partial' }]) {
      stub(() => json({ current: { ...view, rule }, pending: null }))
      expect((await getTarget()).current?.rule).toEqual(rule)
    }
    stub(() => json({ current: { ...view, rule: { kind: 'mystery' } }, pending: null }))
    expect(await getTarget().catch((e: unknown) => e)).toMatchObject({ code: 'bad_response' })
  })
})

describe('errors', () => {
  it('carries the status and the gateway word', async () => {
    stub(() => json({ error: 'SESSION_REQUIRED' }, 401))
    const error = await getAccount().catch((e: unknown) => e)
    expect(error).toBeInstanceOf(GatewayError)
    expect(error).toMatchObject({ status: 401, code: 'SESSION_REQUIRED' })
  })

  it('names a body it cannot read by its status', async () => {
    stub(() => new Response('<html>bad gateway</html>', { status: 502 }))
    expect(await getStatus().catch((e: unknown) => e)).toMatchObject({ status: 502, code: 'HTTP_502' })
  })

  it('does not take an HTML page for an answer (a server that falls back to the app)', async () => {
    stub(() => new Response('<!doctype html>', { status: 200, headers: { 'content-type': 'text/html' } }))
    expect(await getStatus().catch((e: unknown) => e)).toMatchObject({ code: 'bad_response' })
  })

  it('does not accept an answer missing a field the screen reads', async () => {
    stub(() => json({ ...status, halted: 'no' }))
    expect(await getStatus().catch((e: unknown) => e)).toMatchObject({ code: 'bad_response' })
    stub(() => json({ plan: { planId: 'x' } }))
    expect(await getPlansCurrent().catch((e: unknown) => e)).toMatchObject({ code: 'bad_response' })
  })

  it('says network when the request itself fails', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new TypeError('offline')))
    expect(await getStatus().catch((e: unknown) => e)).toMatchObject({ status: 0, code: 'network' })
  })

  it('lets a cancelled request through as an abort, not a gateway error', async () => {
    vi.stubGlobal('fetch', () => Promise.reject(new DOMException('aborted', 'AbortError')))
    const error = await getStatus().catch((e: unknown) => e)
    expect(error).not.toBeInstanceOf(GatewayError)
    expect((error as DOMException).name).toBe('AbortError')
  })

  it('turns a timed-out request into a network GatewayError so hung sockets cannot block forever', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal(
        'fetch',
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
          }),
      )
      const pending = getStatus().catch((e: unknown) => e)
      await vi.advanceTimersByTimeAsync(DEFAULT_TIMEOUT_MS)
      expect(await pending).toMatchObject({ status: 0, code: 'network' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards an AbortSignal to postHalt', async () => {
    let seen: AbortSignal | undefined
    let resolveFetch!: (r: Response) => void
    vi.stubGlobal('fetch', (_url: string, init?: RequestInit) => {
      seen = init?.signal ?? undefined
      return new Promise<Response>((resolve) => { resolveFetch = resolve })
    })
    const controller = new AbortController()
    const pending = postHalt(controller.signal)
    expect(seen).toBeInstanceOf(AbortSignal)
    controller.abort()
    expect(seen?.aborted).toBe(true)
    resolveFetch(new Response(null, { status: 204 }))
    await pending
  })
})

describe('the saved life plan', () => {
  it('reads it, writes it over a version and deletes a version, with the marker on every change', async () => {
    const calls = stub((c) =>
      c.init.method === 'GET' ? json({ version: 7, plan: { kind: 'life-plan' } }) : c.init.method === 'PUT' ? json({ version: 8 }) : new Response(null, { status: 204 }),
    )
    expect(await getLifePlan()).toEqual({ version: 7, plan: { kind: 'life-plan' } })
    expect(await putLifePlan(7, { b: 1, a: 2 })).toEqual({ version: 8 })
    await deleteLifePlan(8)
    expect(calls.map((c) => `${c.init.method} ${c.url} ${header(c, 'x-pbl-request')}`)).toEqual([
      'GET /api/v1/life-plan null',
      'PUT /api/v1/life-plan?version=7 1',
      'DELETE /api/v1/life-plan?version=8 1',
    ])
    // the content is only ever a body, never part of an address
    expect(calls[1]!.init.body).toBe('{"b":1,"a":2}')
    expect(calls.every((c) => c.init.cache === 'no-store')).toBe(true)
  })

  it('takes "nothing saved" only as version 0 with a null plan', async () => {
    stub(() => json({ version: 0, plan: null }))
    expect(await getLifePlan()).toEqual({ version: 0, plan: null })
    for (const body of [{ version: 0, plan: {} }, { version: 3, plan: null }, { version: 1.5, plan: {} }, { version: -1, plan: {} }, { version: 1 }, { version: 1, plan: [] }]) {
      stub(() => json(body))
      expect(await getLifePlan().catch((e: unknown) => e), JSON.stringify(body)).toMatchObject({ code: 'bad_response' })
    }
  })
})
