// Rebalance, Log and the target dialog through the session and the in-memory gateway: expiry while reading and while
// acting, a late answer dropped, the signature rejection that keeps the session, and one sentence per error code.

import { renderToString } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import { GatewayError, type Gateway } from '../../api/gateway'
import { SESSION_ENDED_TEXT, SIGNATURE_REJECTED, createGatewaySession, createLatest, errorText, type Phase } from '../../api/gatewaySession'
import { createMemoryGateway, type MemoryGateway } from '../../api/memoryGateway'
import { examples } from '../../test-support/gatewayExamples'
import { calculateContribution, proposeTarget, skipPlan } from './accountActions'
import { createLogFeed, type LogFeedState } from './logFeed'
import { OUTAGE_SOON, OUTAGE_TITLE } from '../../phone/PhoneHomeError'
import { ErrorBox } from './ui'

async function open(): Promise<{ memory: MemoryGateway; gateway: Gateway; phase(): Phase }> {
  const memory = createMemoryGateway(examples)
  let phase: Phase = { kind: 'checking' }
  const session = createGatewaySession(memory, (p) => (phase = p))
  await session.load()
  return { memory, gateway: session.gateway, phase: () => phase }
}

const target = { assets: [{ symbol: 'SPY', weightBp: 10000 }], rule: { kind: 'none' } } as never
const sign = async (): Promise<unknown> => ({})

describe('Rebalance actions', () => {
  it('skips a plan', async () => {
    const { gateway, memory } = await open()
    expect(await skipPlan(gateway, 'p1')).toEqual({ ok: true, value: undefined })
    expect(memory.calls).toContain('postSkip p1')
  })

  it('sends the owner to login when the session expired during the skip (X5)', async () => {
    const { gateway, memory, phase } = await open()
    memory.session = false
    const outcome = await skipPlan(gateway, 'p1')
    expect(phase()).toEqual({ kind: 'anon', expired: true })
    expect(outcome.ok).toBe(false)
  })

  it('reads again when the plan is no longer open', async () => {
    const { gateway, memory, phase } = await open()
    memory.failNext('postSkip', new GatewayError(409, 'plan-not-open'))
    const outcome = await skipPlan(gateway, 'p1')
    expect(outcome).toMatchObject({ ok: false, refresh: true })
    expect(phase().kind).toBe('authed')
  })

  it('shows the same sentence as every other screen for another code', async () => {
    const { gateway, memory } = await open()
    memory.failNext('postSkip', new GatewayError(500, 'INTERNAL'))
    const outcome = await skipPlan(gateway, 'p1')
    expect(outcome).toMatchObject({ ok: false, message: errorText(new GatewayError(500, 'INTERNAL')) })
  })

  it('reads the plan again when it cannot know whether the skip was made, and not when it was refused (#191)', async () => {
    const { gateway, memory } = await open()
    for (const [status, code, refresh] of [
      [0, 'network', true],
      [200, 'bad_response', true],
      [502, 'HTTP_502', true],
      [429, 'RATE_LIMITED', false],
      [403, 'ORIGIN_MISMATCH', false],
    ] as const) {
      memory.failNext('postSkip', new GatewayError(status, code))
      expect(await skipPlan(gateway, 'p1'), code).toMatchObject({ ok: false, refresh })
    }
  })

  it('calculates extra funds, and sends the owner to login when the session expired', async () => {
    const { gateway, memory, phase } = await open()
    expect(await calculateContribution(gateway, '100')).toMatchObject({ ok: true })
    memory.session = false
    expect(await calculateContribution(gateway, '100')).toMatchObject({ ok: false })
    expect(phase()).toEqual({ kind: 'anon', expired: true })
  })

  it('shows RATE_LIMITED with the shared sentence on the target dialog too', async () => {
    const { gateway, memory } = await open()
    memory.failNext('postTarget', new GatewayError(429, 'RATE_LIMITED'))
    const outcome = await proposeTarget(gateway, target, sign)
    expect(outcome).toMatchObject({ ok: false, message: errorText(new GatewayError(429, 'RATE_LIMITED')) })
  })

  it('names an invalid amount', async () => {
    const { gateway, memory } = await open()
    memory.failNext('getContribution', new GatewayError(400, 'invalid_amount'))
    expect(await calculateContribution(gateway, '0')).toMatchObject({ ok: false, message: '금액을 확인하세요.' })
  })
})

describe('Target dialog', () => {
  it('proposes the target after the fresh signature', async () => {
    const { gateway, memory } = await open()
    const outcome = await proposeTarget(gateway, target, sign)
    expect(outcome.ok).toBe(true)
    expect(memory.calls.filter((c) => c.startsWith('authVerify') || c === 'postTarget')).toEqual(['authVerify target', 'postTarget'])
  })

  it('keeps the session and says so when the signature is rejected', async () => {
    const { gateway, memory, phase } = await open()
    memory.failNext('authVerify', new GatewayError(401, 'SESSION_REQUIRED'))
    const outcome = await proposeTarget(gateway, target, sign)
    expect(outcome).toMatchObject({ ok: false, message: errorText(new GatewayError(401, SIGNATURE_REJECTED)) })
    expect(outcome.ok === false && outcome.message).toContain('패스키 서명이 받아들여지지 않았습니다')
    expect(phase().kind).toBe('authed')
    expect(memory.calls).not.toContain('postTarget')
  })

  it('sends the owner to login when the session expired before the change', async () => {
    const { gateway, memory, phase } = await open()
    memory.failNext('postTarget', new GatewayError(401, 'SESSION_REQUIRED'))
    const outcome = await proposeTarget(gateway, target, sign)
    expect(outcome.ok).toBe(false)
    expect(phase()).toEqual({ kind: 'anon', expired: true })
  })

  it('sends the owner to login when the session expired before the signature (#26)', async () => {
    const { gateway, memory, phase } = await open()
    memory.session = false
    const outcome = await proposeTarget(gateway, target, sign)
    expect(outcome).toEqual({ ok: false, message: SESSION_ENDED_TEXT, refresh: false })
    expect(phase()).toEqual({ kind: 'anon', expired: true })
    expect(memory.calls).not.toContain('postTarget')
  })

  it('reads the target through the session: expiry while reading ends the session', async () => {
    const { gateway, memory, phase } = await open()
    memory.session = false
    await expect(gateway.getTarget()).rejects.toBeInstanceOf(GatewayError)
    expect(phase()).toEqual({ kind: 'anon', expired: true })
  })
})

describe('Log feed', () => {
  function feedOn(gateway: Gateway): { states: LogFeedState[]; feed: ReturnType<typeof createLogFeed> } {
    const states: LogFeedState[] = []
    return { states, feed: createLogFeed(gateway, (s) => states.push(s)) }
  }

  it('reads the first page', async () => {
    const { gateway } = await open()
    const { feed } = feedOn(gateway)
    await feed.load()
    expect(feed.state.phase).toBe('ready')
    expect(feed.state.items.length).toBeGreaterThan(0)
  })

  it('ends the session when it expired while reading', async () => {
    const { gateway, memory, phase } = await open()
    memory.session = false
    const { feed } = feedOn(gateway)
    await feed.load()
    expect(phase()).toEqual({ kind: 'anon', expired: true })
  })

  it('drops an answer that arrives after a newer read', async () => {
    const { gateway, memory } = await open()
    const { feed } = feedOn(gateway)
    const hold = memory.holdNext('getLog')
    const old = feed.load('FILL_OBSERVED')
    const newer = feed.load('')
    await newer
    const afterNewer = feed.state
    hold.release()
    await old
    expect(feed.state).toEqual(afterNewer)
    expect(feed.state.kind).toBe('')
  })

  it('reports nothing after it is disposed', async () => {
    const { gateway, memory } = await open()
    const { feed, states } = feedOn(gateway)
    const hold = memory.holdNext('getLog')
    const read = feed.load()
    const seen = states.length
    feed.dispose()
    hold.release()
    await read
    expect(states.length).toBe(seen)
  })

  it('keeps a failure as the same error the other screens show', async () => {
    const { gateway, memory } = await open()
    const { feed } = feedOn(gateway)
    memory.failNext('getLog', new GatewayError(0, 'network'))
    await feed.load()
    expect(feed.state.phase).toBe('error')
    expect(renderToString(<ErrorBox error={feed.state.error} />)).toContain('Mac에 연결하지 못했습니다')
  })
})

describe('Late answers', () => {
  it('createLatest aborts the read before it and the one in flight when the screen goes', () => {
    const latest = createLatest()
    const first = latest.begin()
    const second = latest.begin()
    expect(first.aborted).toBe(true)
    expect(second.aborted).toBe(false)
    latest.abort()
    expect(second.aborted).toBe(true)
  })

  it('a filter change clears the old kind, so "more" cannot mix kinds', async () => {
    const { gateway, memory } = await open()
    const feed = createLogFeed(gateway, () => {})
    await feed.load()
    const hold = memory.holdNext('getLog')
    const pending = feed.load('FILL_OBSERVED')
    expect(feed.state).toMatchObject({ items: [], next: null, kind: 'FILL_OBSERVED' })
    await feed.more()
    hold.release()
    await pending
  })
})

describe('Error codes read the same on every screen', () => {
  it.each(['network', 'bad_response', 'RATE_LIMITED', 'ORIGIN_MISMATCH', SIGNATURE_REJECTED, 'INTERNAL'])('%s', (code) => {
    const error = new GatewayError(500, code)
    const html = renderToString(<ErrorBox error={error} />)
    // A Mac out of reach is said as the phone home says it.
    const words = code === 'network' ? `${OUTAGE_TITLE}. ${OUTAGE_SOON}` : errorText(error)
    // The words, whatever marks them up (what is in brackets stays on one line).
    expect(html.replace(/<[^>]+>/g, '')).toContain(words.replace(/'/g, '&#x27;'))
  })
})

// Every account file goes through the session's guarded gateway. The two that import the HTTP module by name are named here,
// each with its reason, so a third one has to be added on purpose.
const NO_SESSION_YET: Record<string, string> = {
  'LoginScreen.tsx': 'login and enrolment run before any session exists, so there is no session to end (the open calls)',
  'session.tsx': 'the one place that picks the adapter: it hands httpGateway to the session module, which guards it',
}

describe('The account files never call the HTTP functions', () => {
  const dir = new URL('./', import.meta.url)
  const importsHttp = /import\s*\{[^}]*\b(get[A-Z]\w*|post[A-Z]\w*|delete[A-Z]\w*|auth\w+|enroll\w+|logout|httpGateway)\b[^}]*\}\s*from\s*'\.\.\/\.\.\/api\/gateway'/

  it('only the named files import them', async () => {
    const { readdirSync, readFileSync } = await import('node:fs')
    const files = readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f))
    const importing = files.filter((f) => importsHttp.test(readFileSync(new URL(f, dir), 'utf8'))).sort()
    expect(importing).toEqual(Object.keys(NO_SESSION_YET).sort())
  })

  it('scans the files the notifications and the screens live in', async () => {
    const { readdirSync } = await import('node:fs')
    const files = readdirSync(dir)
    for (const f of ['PushToggle.tsx', 'push.ts', 'RebalanceScreen.tsx', 'LogScreen.tsx', 'TargetDialog.tsx', 'HomeScreen.tsx', 'accountActions.ts', 'logFeed.ts', 'useResource.ts']) expect(files).toContain(f)
  })
})

// #190: the gateway makes no preview for a target that holds a Korean listing.
describe('a contribution preview the target refuses (#190)', () => {
  it('says to take the listing out of the target', async () => {
    const { gateway, memory } = await open()
    memory.failNext('getContribution', new GatewayError(409, 'invalid_target'))
    expect(await calculateContribution(gateway, '100')).toMatchObject({ ok: false, message: '목표에 국내 종목이 있어 계산하지 않습니다. 목표에서 빼세요.' })
  })
})
