// A fake gateway for the account specs: it answers /api/v1/* from the synthetic examples and keeps the little state the
// screens need (a session, a halt, a step-up). Every request is recorded, so a spec can check what the screens sent.

import type { Page } from '@playwright/test'
import { examples } from './examples.mjs'
import { setHalted } from './halted'

export interface Call {
  method: string
  path: string
  query: string
  headers: Record<string, string>
  body: unknown
}

export interface FakeGateway {
  session: boolean
  stepUp: boolean
  status: Record<string, any>
  account: Record<string, any>
  plan: Record<string, any>
  contribution: Record<string, any>
  /** `{current, pending}` of GET /api/v1/target. */
  target: Record<string, any>
  fills: Record<string, any>
  /** Pages of the log in the order they are asked for; the last page repeats. */
  logPages: Record<string, any>[]
  pushKey: string | null
  /** Credential ids the fake enrollment has seen; login offers these. */
  credentialIds: string[]
  /** Forces an answer for a path (`METHOD /path`), for error cases. */
  force: Map<string, { status: number; body?: unknown }>
  calls: Call[]
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

export function freshGateway(): FakeGateway {
  return {
    session: true,
    stepUp: false,
    status: clone(examples.status),
    account: clone(examples.account),
    plan: clone(examples.plansCurrent),
    contribution: clone(examples.contribution),
    target: clone(examples.target),
    fills: clone(examples.fillsSummary),
    logPages: [clone(examples.log)],
    pushKey: examples.pushKey.publicKey as string,
    credentialIds: [],
    force: new Map(),
    calls: [],
  }
}

/**
 * The example plan with a sell beside its buy. A plan short of dollars has a sells-only plan only when it has sells, so a
 * spec about the sells-first way, or about placing anything of a short plan, needs one.
 */
export function withSell(gw: FakeGateway = freshGateway()): FakeGateway {
  const legs = gw.plan.plan.legs
  gw.plan.plan.legs = [...legs, { ...legs[0], legNo: legs.length + 1, symbol: 'BBB', side: 'SELL' }]
  return gw
}

/**
 * A quiet day of a target whose rule has no band: `none` has no limits, `written` has limits on its assets that the rule
 * does not judge. `flat` is a band of no width with a weight on each side of it (#207).
 */
export function withWeights(kind: 'none' | 'written' | 'flat', gw: FakeGateway = freshGateway()): FakeGateway {
  const judged = kind === 'flat'
  const width = kind === 'written' ? 5 : 0
  const base = gw.account.positions[0]
  const row = (symbol: string, weightPct: number, targetPct: number) => {
    const off = weightPct - targetPct
    const band = !judged || off === 0 ? 'inside' : off > 0 ? 'above' : 'below'
    return { ...base, symbol, weightPct, targetPct, lowerPct: targetPct - width, upperPct: targetPct + width, band }
  }
  gw.plan = clone(examples.plansNone)
  gw.account.bandRule = judged
  gw.account.positions = [row('AAA', 49.9, 50), row('BBB', 37.6, 37.5), row('CCC', 12.5, 12.5)]
  return gw
}

function b64url(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes) text += String.fromCharCode(byte)
  return btoa(text).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

export function callsTo(gw: FakeGateway, method: string, path: string): Call[] {
  return gw.calls.filter((c) => c.method === method && c.path === path)
}

export async function openGateway(page: Page, gw: FakeGateway, hash = ''): Promise<void> {
  await useGateway(page, gw)
  await page.goto(`/${hash}`)
}

export async function useGateway(page: Page, gw: FakeGateway): Promise<void> {
  await page.route('**/api/v1/**', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    const method = request.method()
    const path = url.pathname
    let body: unknown = null
    const raw = request.postData()
    if (raw) {
      try {
        body = JSON.parse(raw)
      } catch {
        body = raw
      }
    }
    gw.calls.push({ method, path, query: url.search, headers: request.headers(), body })
    const json = (data: unknown, status = 200) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) })
    const none = () => route.fulfill({ status: 204 })
    const fail = (status: number, error: string) => json({ error }, status)

    const forced = gw.force.get(`${method} ${path}`)
    if (forced) return forced.body === undefined ? route.fulfill({ status: forced.status }) : json(forced.body, forced.status)

    const open = path.startsWith('/api/v1/auth/') && !path.endsWith('/logout') ? true : path.startsWith('/api/v1/enroll/')
    if (!open && !gw.session) return fail(401, 'SESSION_REQUIRED')
    if (method !== 'GET' && request.headers()['x-pbl-request'] !== '1') return fail(403, 'ORIGIN_MISMATCH')

    switch (`${method} ${path}`) {
      case 'GET /api/v1/status':
        return json(gw.status)
      case 'GET /api/v1/account':
        return json(gw.account)
      case 'GET /api/v1/plans/current':
        return json(gw.plan)
      case 'GET /api/v1/contribution':
        return json({ ...gw.contribution, usd: url.searchParams.get('usd') })
      case 'GET /api/v1/target':
        return json(gw.target)
      case 'GET /api/v1/fills/summary':
        return json(gw.fills)
      case 'GET /api/v1/log': {
        const asked = gw.calls.filter((c) => c.method === 'GET' && c.path === '/api/v1/log').length
        return json(gw.logPages[Math.min(asked - 1, gw.logPages.length - 1)])
      }
      case 'POST /api/v1/halt':
        setHalted(gw)
        return none()
      case 'POST /api/v1/auth/logout':
        gw.session = false
        return none()
      case 'POST /api/v1/target':
        if (!gw.stepUp) return fail(403, 'UV_REQUIRED')
        gw.stepUp = false
        return json(examples.targetPost)
      case 'DELETE /api/v1/target/pending': {
        const hash = url.searchParams.get('targetHashPrefix')
        const at = url.searchParams.get('effectiveAt')
        if (!hash || !at) return fail(400, 'invalid_pending')
        const waiting = gw.target.pending
        if (!waiting) return fail(409, 'nothing-pending')
        if (waiting.targetHashPrefix !== hash || waiting.effectiveAt !== at) return fail(409, 'pending-changed')
        gw.status = { ...gw.status, targetPending: null }
        gw.target = { ...gw.target, pending: null }
        return none()
      }
      case 'GET /api/v1/push/key':
        return gw.pushKey ? json({ publicKey: gw.pushKey }) : fail(404, 'no-push-key')
      case 'POST /api/v1/push/subscribe':
        return none()
      case 'POST /api/v1/auth/options': {
        if (gw.credentialIds.length === 0) return fail(403, 'CREDENTIAL_REVOKED')
        const challenge = b64url(crypto.getRandomValues(new Uint8Array(32)))
        return json({
          publicKey: {
            challenge,
            timeout: 60000,
            rpId: 'localhost',
            allowCredentials: gw.credentialIds.map((id) => ({ type: 'public-key', id })),
            userVerification: 'required',
          },
        })
      }
      case 'POST /api/v1/auth/verify': {
        const b = body as { credential?: { response?: { signature?: unknown } }; purpose?: string }
        if (typeof b?.credential?.response?.signature !== 'string') return fail(400, 'invalid_body')
        if (b.purpose === 'target') {
          // a step-up belongs to an open session: with none, the gateway's plain 401 (same word as a rejected signature)
          if (!gw.session) return fail(401, 'SESSION_REQUIRED')
          gw.stepUp = true
          return none()
        }
        gw.session = true
        return none()
      }
      case 'POST /api/v1/enroll/options': {
        if ((body as { code?: string })?.code !== 'a1b2c3d4') return fail(403, 'ENROLL_CODE_INVALID')
        const challenge = b64url(crypto.getRandomValues(new Uint8Array(32)))
        return json({
          publicKey: {
            rp: { name: 'Portfolio Backtest Lab', id: 'localhost' },
            user: { id: b64url(crypto.getRandomValues(new Uint8Array(16))), name: 'owner', displayName: 'Portfolio Backtest Lab owner' },
            challenge,
            pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
            timeout: 60000,
            attestation: 'none',
            authenticatorSelection: { requireResidentKey: false, residentKey: 'discouraged', userVerification: 'required' },
          },
        })
      }
      case 'POST /api/v1/enroll/verify': {
        const b = body as { code?: string; credential?: { rawId?: string; response?: { attestationObject?: unknown } } }
        if (b?.code !== 'a1b2c3d4') return fail(403, 'ENROLL_CODE_INVALID')
        if (typeof b.credential?.response?.attestationObject !== 'string' || typeof b.credential.rawId !== 'string') return fail(400, 'invalid_body')
        gw.credentialIds.push(b.credential.rawId)
        return none()
      }
    }
    if (path.endsWith('/skip')) return none()
    return fail(404, 'not_found')
  })
}

/** A CTAP2 platform authenticator that verifies the user, so the real WebAuthn calls in the page succeed (Chromium only). */
export async function addVirtualAuthenticator(page: Page): Promise<void> {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('WebAuthn.enable')
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  })
}
