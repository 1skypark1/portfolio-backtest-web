// The browser's side of the gateway API (docs/CONTRACT.md §8.12). Same origin only: every URL is relative, the session
// cookie (`__Host-pbl`, HttpOnly) is sent by the browser and is never visible here, and a request that changes state
// carries `X-PBL-Request: 1` (W4). Answers are checked for the fields the screens read, so a server that answers with
// something else (the app page, an error page) is reported as `bad_response` and not shown as data.
//
// Money and prices are decimal strings, kept as strings. Nothing in this file or the screens computes with them.

export class GatewayError extends Error {
  readonly status: number
  /** The gateway's word (`SESSION_REQUIRED`, `plan-not-open`, ...), or `network`, `bad_response`, `HTTP_<status>`. */
  readonly code: string

  constructor(status: number, code: string) {
    super(`gateway ${status} ${code}`)
    this.name = 'GatewayError'
    this.status = status
    this.code = code
  }
}

// ---------------------------------------------------------------------------------------------------------- types

export interface Status {
  mode: string
  liveOrders: number
  halted: boolean
  haltCodes: string[]
  haltedAt: string | null
  haltedBy: string | null
  lastSnapshotAt: string | null
  quoteAgeSec: number | null
  nextCheckAt: string
  ledger: { chainOk: boolean; headSeq: number; headHashPrefix: string; lastReconcileAt: string | null; reconcileOk: boolean | null }
  targetPending: { effectiveAt: string } | null
}

export interface Position {
  symbol: string
  qty: number
  priceUsd: string
  valueUsd: string
  weightPct: number
  targetPct: number
  lowerPct: number
  upperPct: number
  /** `inside`, `above`, `below`, `untracked`; anything else is shown as it is. */
  band: string
}

export interface Account {
  asOf: string | null
  stale: boolean
  totalUsd: string
  totalKrw: string
  fxUsdKrw: string
  cashUsd: string
  cashKrw: string
  /** The target's rule has a band, so `band` is a verdict. Absent from a gateway older than the field. */
  bandRule?: boolean
  positions: Position[]
  curve: { date: string; totalUsd: string }[]
}

export interface Leg {
  legNo: number
  symbol: string
  side: string
  qty: number
  orderType: string
  timeInForce: string
  limitPriceUsd: string
  estNotionalUsd: string
  /** `none`, `matched`, `different`. */
  match: string
}

export interface Plan {
  planId: string
  planHashPrefix: string
  state: string
  variant: string
  funded: boolean
  reason: string
  createdAt: string
  cutoffAt: string
  legs: Leg[]
  totals: { sellUsd: string; buyUsd: string; feeUsd: string; slippageUsd: string }
  dollars: { haveUsd: string; needUsd: string; shortUsd: string }
  after: { symbol: string; weightPct: number }[]
  alternatives: { variant: string; planId: string; funded: boolean }[]
}

export interface Contribution {
  usd: string
  asOf: string | null
  legs: { symbol: string; qty: number; costUsd: string; weightAfterPct: number }[]
  leftUsd: string
}

export interface LogItem {
  seq: number
  at: string
  kind: string
  code: string
  symbol?: string
  side?: string
  qty?: number
  priceUsd?: string
  diffPct?: number
  /** Against the close; the same sign as diffPct. Absent until the close is known, and always for a Korean symbol. */
  closeDiffPct?: number
}

export interface LogPage {
  items: LogItem[]
  next: number | null
}

export interface FillsSummary {
  count: number
  since: string
  meanDiffPct: number
  meanCloseDiffPct?: number
  assumedSlipPct: number
}

export type TargetRule =
  | { kind: 'none' }
  | { kind: 'calendar'; period: 'monthly' | 'quarterly' | 'semiannual' | 'annual' }
  | { kind: 'interval'; months: number; startMonth: string }
  | { kind: 'band' | 'composite'; bandBp: number; policy: 'full' | 'partial' }

export interface Target {
  assets: { symbol: string; weightBp: number; lowerBp?: number; upperBp?: number }[]
  rule: TargetRule
  cooldownHours: number
}

/** A target as `GET /api/v1/target` shows it: the current one has no `proposedAt`, the waiting one has. */
export interface TargetView extends Target {
  targetHashPrefix: string
  effectiveAt: string
  proposedAt?: string
}

/** Names one waiting change. The hash is of the contents, so a change proposed again has the same one: the time tells the two apart. */
export type ShownChange = Pick<TargetView, 'targetHashPrefix' | 'effectiveAt'>

export const sameChange = (a: ShownChange, b: ShownChange): boolean => a.targetHashPrefix === b.targetHashPrefix && a.effectiveAt === b.effectiveAt

export interface TargetState {
  current: TargetView | null
  pending: TargetView | null
}

export interface PushSubscriptionJson {
  endpoint: string
  expirationTime?: number | null
  keys: { p256dh: string; auth: string }
}

/** The saved life plan (§8.12 W8). The gateway does not interpret it; `null` and version 0 mean nothing is saved. */
export interface LifePlanSnapshot {
  version: number
  plan: object | null
}

// ------------------------------------------------------------------------------------------------------- reading

type Obj = Record<string, unknown>

function bad(): never {
  throw new GatewayError(200, 'bad_response')
}

function obj(v: unknown): Obj {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Obj) : bad()
}
function str(o: Obj, k: string): string {
  const v = o[k]
  return typeof v === 'string' ? v : bad()
}
function num(o: Obj, k: string): number {
  const v = o[k]
  return typeof v === 'number' && Number.isFinite(v) ? v : bad()
}
function bool(o: Obj, k: string): boolean {
  const v = o[k]
  return typeof v === 'boolean' ? v : bad()
}
function strOrNull(o: Obj, k: string): string | null {
  const v = o[k]
  return v === null || v === undefined ? null : typeof v === 'string' ? v : bad()
}
function numOrNull(o: Obj, k: string): number | null {
  const v = o[k]
  return v === null || v === undefined ? null : typeof v === 'number' && Number.isFinite(v) ? v : bad()
}
function list(o: Obj, k: string): unknown[] {
  const v = o[k]
  return Array.isArray(v) ? v : bad()
}

function readStatus(v: unknown): Status {
  const o = obj(v)
  const ledger = obj(o.ledger)
  const pending = o.targetPending
  return {
    mode: str(o, 'mode'),
    liveOrders: num(o, 'liveOrders'),
    halted: bool(o, 'halted'),
    haltCodes: list(o, 'haltCodes').map((c) => (typeof c === 'string' ? c : bad())),
    haltedAt: strOrNull(o, 'haltedAt'),
    haltedBy: strOrNull(o, 'haltedBy'),
    lastSnapshotAt: strOrNull(o, 'lastSnapshotAt'),
    quoteAgeSec: numOrNull(o, 'quoteAgeSec'),
    nextCheckAt: str(o, 'nextCheckAt'),
    ledger: {
      chainOk: bool(ledger, 'chainOk'),
      headSeq: num(ledger, 'headSeq'),
      headHashPrefix: str(ledger, 'headHashPrefix'),
      lastReconcileAt: strOrNull(ledger, 'lastReconcileAt'),
      reconcileOk: ledger.reconcileOk === null || ledger.reconcileOk === undefined ? null : bool(ledger, 'reconcileOk'),
    },
    targetPending: pending === null || pending === undefined ? null : { effectiveAt: str(obj(pending), 'effectiveAt') },
  }
}

function readAccount(v: unknown): Account {
  const o = obj(v)
  return {
    asOf: strOrNull(o, 'asOf'),
    stale: bool(o, 'stale'),
    totalUsd: str(o, 'totalUsd'),
    totalKrw: str(o, 'totalKrw'),
    fxUsdKrw: str(o, 'fxUsdKrw'),
    cashUsd: str(o, 'cashUsd'),
    cashKrw: str(o, 'cashKrw'),
    ...(o.bandRule === undefined ? {} : { bandRule: bool(o, 'bandRule') }),
    positions: list(o, 'positions').map((p) => {
      const q = obj(p)
      return {
        symbol: str(q, 'symbol'),
        qty: num(q, 'qty'),
        priceUsd: str(q, 'priceUsd'),
        valueUsd: str(q, 'valueUsd'),
        weightPct: num(q, 'weightPct'),
        targetPct: num(q, 'targetPct'),
        lowerPct: num(q, 'lowerPct'),
        upperPct: num(q, 'upperPct'),
        band: str(q, 'band'),
      }
    }),
    curve: list(o, 'curve').map((c) => {
      const q = obj(c)
      return { date: str(q, 'date'), totalUsd: str(q, 'totalUsd') }
    }),
  }
}

function readPlan(v: unknown): Plan | null {
  const root = obj(v)
  if (root.plan === null) return null
  const o = obj(root.plan)
  const totals = obj(o.totals)
  const dollars = obj(o.dollars)
  return {
    planId: str(o, 'planId'),
    planHashPrefix: str(o, 'planHashPrefix'),
    state: str(o, 'state'),
    variant: str(o, 'variant'),
    funded: bool(o, 'funded'),
    reason: str(o, 'reason'),
    createdAt: str(o, 'createdAt'),
    cutoffAt: str(o, 'cutoffAt'),
    legs: list(o, 'legs').map((l) => {
      const q = obj(l)
      return {
        legNo: num(q, 'legNo'),
        symbol: str(q, 'symbol'),
        side: str(q, 'side'),
        qty: num(q, 'qty'),
        orderType: str(q, 'orderType'),
        timeInForce: str(q, 'timeInForce'),
        limitPriceUsd: str(q, 'limitPriceUsd'),
        estNotionalUsd: str(q, 'estNotionalUsd'),
        match: str(q, 'match'),
      }
    }),
    totals: { sellUsd: str(totals, 'sellUsd'), buyUsd: str(totals, 'buyUsd'), feeUsd: str(totals, 'feeUsd'), slippageUsd: str(totals, 'slippageUsd') },
    dollars: { haveUsd: str(dollars, 'haveUsd'), needUsd: str(dollars, 'needUsd'), shortUsd: str(dollars, 'shortUsd') },
    after: list(o, 'after').map((a) => {
      const q = obj(a)
      return { symbol: str(q, 'symbol'), weightPct: num(q, 'weightPct') }
    }),
    alternatives: list(o, 'alternatives').map((a) => {
      const q = obj(a)
      return { variant: str(q, 'variant'), planId: str(q, 'planId'), funded: bool(q, 'funded') }
    }),
  }
}

function readContribution(v: unknown): Contribution {
  const o = obj(v)
  return {
    usd: str(o, 'usd'),
    asOf: strOrNull(o, 'asOf'),
    legs: list(o, 'legs').map((l) => {
      const q = obj(l)
      return { symbol: str(q, 'symbol'), qty: num(q, 'qty'), costUsd: str(q, 'costUsd'), weightAfterPct: num(q, 'weightAfterPct') }
    }),
    leftUsd: str(o, 'leftUsd'),
  }
}

function readLog(v: unknown): LogPage {
  const o = obj(v)
  return {
    items: list(o, 'items').map((i) => {
      const q = obj(i)
      const item: LogItem = { seq: num(q, 'seq'), at: str(q, 'at'), kind: str(q, 'kind'), code: str(q, 'code') }
      if (q.symbol !== undefined) item.symbol = str(q, 'symbol')
      if (q.side !== undefined) item.side = str(q, 'side')
      if (q.qty !== undefined) item.qty = num(q, 'qty')
      if (q.priceUsd !== undefined) item.priceUsd = str(q, 'priceUsd')
      if (q.diffPct !== undefined) item.diffPct = num(q, 'diffPct')
      if (q.closeDiffPct !== undefined) item.closeDiffPct = num(q, 'closeDiffPct')
      return item
    }),
    next: numOrNull(o, 'next'),
  }
}

const PERIODS = ['monthly', 'quarterly', 'semiannual', 'annual']

function readRule(v: unknown): TargetRule {
  const o = obj(v)
  switch (str(o, 'kind')) {
    case 'none':
      return { kind: 'none' }
    case 'calendar': {
      const period = str(o, 'period')
      return PERIODS.includes(period) ? { kind: 'calendar', period: period as 'monthly' } : bad()
    }
    case 'interval':
      return { kind: 'interval', months: num(o, 'months'), startMonth: str(o, 'startMonth') }
    case 'band':
    case 'composite': {
      const policy = str(o, 'policy')
      if (policy !== 'full' && policy !== 'partial') return bad()
      return { kind: str(o, 'kind') as 'band', bandBp: num(o, 'bandBp'), policy }
    }
    default:
      return bad()
  }
}

function readTargetView(v: unknown): TargetView | null {
  if (v === null || v === undefined) return null
  const o = obj(v)
  const view: TargetView = {
    assets: list(o, 'assets').map((a) => {
      const q = obj(a)
      const asset: Target['assets'][number] = { symbol: str(q, 'symbol'), weightBp: num(q, 'weightBp') }
      if (q.lowerBp !== undefined && q.lowerBp !== null) asset.lowerBp = num(q, 'lowerBp')
      if (q.upperBp !== undefined && q.upperBp !== null) asset.upperBp = num(q, 'upperBp')
      return asset
    }),
    rule: readRule(o.rule),
    cooldownHours: num(o, 'cooldownHours'),
    targetHashPrefix: str(o, 'targetHashPrefix'),
    effectiveAt: str(o, 'effectiveAt'),
  }
  if (o.proposedAt !== undefined) view.proposedAt = str(o, 'proposedAt')
  return view
}

function readTargetState(v: unknown): TargetState {
  const o = obj(v)
  return { current: readTargetView(o.current), pending: readTargetView(o.pending) }
}

function readFills(v: unknown): FillsSummary {
  const o = obj(v)
  const out: FillsSummary = { count: num(o, 'count'), since: str(o, 'since'), meanDiffPct: num(o, 'meanDiffPct'), assumedSlipPct: num(o, 'assumedSlipPct') }
  if (o.meanCloseDiffPct !== undefined) out.meanCloseDiffPct = num(o, 'meanCloseDiffPct')
  return out
}

const version = (o: Obj): number => {
  const v = num(o, 'version')
  return Number.isSafeInteger(v) && v >= 0 ? v : bad()
}

function readLifePlan(v: unknown): LifePlanSnapshot {
  const o = obj(v)
  const snapshot = { version: version(o), plan: o.plan === null ? null : obj(o.plan) }
  return (snapshot.version === 0) === (snapshot.plan === null) ? snapshot : bad()
}

// -------------------------------------------------------------------------------------------------------- request

const BASE = '/api/v1'
/** Hard cap for any gateway request so a blackholed socket cannot hang forever and starve the browser connection pool. */
export const DEFAULT_TIMEOUT_MS = 15_000

/** Combines an optional caller signal with a timeout; reports whether the timeout (not the caller) fired. */
function withTimeout(caller?: AbortSignal, timeoutMs = DEFAULT_TIMEOUT_MS): { signal: AbortSignal; timedOut(): boolean; cleanup(): void } {
  const controller = new AbortController()
  let expired = false
  const onCallerAbort = () => controller.abort(caller?.reason)
  if (caller) {
    if (caller.aborted) controller.abort(caller.reason)
    else caller.addEventListener('abort', onCallerAbort, { once: true })
  }
  const timer = setTimeout(() => {
    expired = true
    controller.abort()
  }, timeoutMs)
  return {
    signal: controller.signal,
    timedOut: () => expired,
    cleanup() {
      clearTimeout(timer)
      caller?.removeEventListener('abort', onCallerAbort)
    },
  }
}

async function send(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<Response> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  // W4: anything that changes state says so. A GET needs nothing.
  if (method !== 'GET') headers['X-PBL-Request'] = '1'
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const timeout = withTimeout(signal)
  let response: Response
  try {
    response = await fetch(`${BASE}${path}`, {
      method,
      headers,
      credentials: 'same-origin',
      cache: 'no-store',
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: timeout.signal,
    })
  } catch (error) {
    // A caller-cancelled request is not a gateway problem; a timeout is a network failure so the screen can recover.
    if (!timeout.timedOut() && error instanceof DOMException && error.name === 'AbortError') throw error
    throw new GatewayError(0, 'network')
  } finally {
    timeout.cleanup()
  }
  if (response.ok) return response
  let code = `HTTP_${response.status}`
  try {
    const parsed: unknown = await response.json()
    const word = typeof parsed === 'object' && parsed !== null ? (parsed as Obj).error : undefined
    if (typeof word === 'string' && word.length > 0 && word.length <= 64) code = word
  } catch {
    // the status stands in for the word
  }
  throw new GatewayError(response.status, code)
}

async function readJson(response: Response): Promise<unknown> {
  try {
    return await response.json()
  } catch {
    return bad()
  }
}

async function getJson<T>(path: string, read: (v: unknown) => T, signal?: AbortSignal): Promise<T> {
  return read(await readJson(await send('GET', path, undefined, signal)))
}

async function post(path: string, body?: unknown, method: 'POST' | 'DELETE' = 'POST', signal?: AbortSignal): Promise<void> {
  await send(method, path, body, signal)
}

// ----------------------------------------------------------------------------------------------------- endpoints

export const getStatus = (signal?: AbortSignal): Promise<Status> => getJson('/status', readStatus, signal)
export const getAccount = (signal?: AbortSignal): Promise<Account> => getJson('/account', readAccount, signal)
export const getPlansCurrent = (signal?: AbortSignal): Promise<Plan | null> => getJson('/plans/current', readPlan, signal)
export const getTarget = (signal?: AbortSignal): Promise<TargetState> => getJson('/target', readTargetState, signal)
export const getFillsSummary = (signal?: AbortSignal): Promise<FillsSummary> => getJson('/fills/summary', readFills, signal)

export const getContribution = (usd: string, signal?: AbortSignal): Promise<Contribution> =>
  getJson(`/contribution?usd=${encodeURIComponent(usd)}`, readContribution, signal)

export function getLog(query: { kind?: string; before?: number }, signal?: AbortSignal): Promise<LogPage> {
  const parts: string[] = []
  if (query.kind) parts.push(`kind=${encodeURIComponent(query.kind)}`)
  if (query.before !== undefined) parts.push(`before=${query.before}`)
  return getJson(`/log${parts.length > 0 ? `?${parts.join('&')}` : ''}`, readLog, signal)
}

export const postHalt = (signal?: AbortSignal): Promise<void> => post('/halt', undefined, 'POST', signal)
export const postSkip = (planId: string): Promise<void> => post(`/plans/${encodeURIComponent(planId)}/skip`)
/** Cancels the waiting change the screen showed. Another one waiting (or none) is a 409 and nothing is cancelled. */
export const deletePendingTarget = (shown: ShownChange): Promise<void> =>
  post(`/target/pending?targetHashPrefix=${encodeURIComponent(shown.targetHashPrefix)}&effectiveAt=${encodeURIComponent(shown.effectiveAt)}`, undefined, 'DELETE')

export async function postTarget(target: Target): Promise<{ effectiveAt: string }> {
  const o = obj(await readJson(await send('POST', '/target', target)))
  return { effectiveAt: str(o, 'effectiveAt') }
}

/** The WebAuthn request options, as the gateway made them (base64url fields). */
export async function authOptions(): Promise<unknown> {
  return readJson(await send('POST', '/auth/options'))
}

/** A login, or (`purpose: 'target'`) the fresh signature that one target change needs (T3). */
export function authVerify(credential: unknown, purpose: 'login' | 'target' = 'login'): Promise<void> {
  return post('/auth/verify', purpose === 'target' ? { credential, purpose } : { credential })
}

export const logout = (): Promise<void> => post('/auth/logout')

export async function enrollOptions(code: string): Promise<unknown> {
  return readJson(await send('POST', '/enroll/options', { code }))
}

export const enrollVerify = (code: string, credential: unknown): Promise<void> => post('/enroll/verify', { code, credential })

export async function getPushKey(): Promise<string> {
  return str(obj(await readJson(await send('GET', '/push/key'))), 'publicKey')
}

export const postSubscribe = (subscription: PushSubscriptionJson): Promise<void> => post('/push/subscribe', subscription)

export const getLifePlan = (signal?: AbortSignal): Promise<LifePlanSnapshot> => getJson('/life-plan', readLifePlan, signal)

/** Saves over version `base` (0: nothing saved) and returns the new version. */
export async function putLifePlan(base: number, plan: object, signal?: AbortSignal): Promise<{ version: number }> {
  return { version: version(obj(await readJson(await send('PUT', `/life-plan?version=${base}`, plan, signal)))) }
}

export async function deleteLifePlan(base: number, signal?: AbortSignal): Promise<void> {
  await send('DELETE', `/life-plan?version=${base}`, undefined, signal)
}

// ------------------------------------------------------------------------------------------------------ the seam

/**
 * The gateway as the screens use it. Two adapters satisfy it: `httpGateway` (below) and the in-memory one that answers from
 * the canonical API examples (`memoryGateway.ts`). Every account screen gets one through the session (`gatewaySession.ts`)
 * and never calls the HTTP functions above directly. The one exception is the login screen, which signs in and enrols
 * before there is a session; `accountScreens.test.tsx` names it, and the file that picks the adapter, as the only importers.
 */
export interface Gateway {
  getStatus(signal?: AbortSignal): Promise<Status>
  getAccount(signal?: AbortSignal): Promise<Account>
  getPlansCurrent(signal?: AbortSignal): Promise<Plan | null>
  getTarget(signal?: AbortSignal): Promise<TargetState>
  getFillsSummary(signal?: AbortSignal): Promise<FillsSummary>
  getContribution(usd: string, signal?: AbortSignal): Promise<Contribution>
  getLog(query: { kind?: string; before?: number }, signal?: AbortSignal): Promise<LogPage>
  postHalt(signal?: AbortSignal): Promise<void>
  postSkip(planId: string): Promise<void>
  deletePendingTarget(shown: ShownChange): Promise<void>
  postTarget(target: Target): Promise<{ effectiveAt: string }>
  authOptions(): Promise<unknown>
  authVerify(credential: unknown, purpose?: 'login' | 'target'): Promise<void>
  logout(): Promise<void>
  enrollOptions(code: string): Promise<unknown>
  enrollVerify(code: string, credential: unknown): Promise<void>
  getPushKey(): Promise<string>
  postSubscribe(subscription: PushSubscriptionJson): Promise<void>
  getLifePlan(signal?: AbortSignal): Promise<LifePlanSnapshot>
  putLifePlan(base: number, plan: object, signal?: AbortSignal): Promise<{ version: number }>
  deleteLifePlan(base: number, signal?: AbortSignal): Promise<void>
}

export const httpGateway: Gateway = {
  getStatus,
  getAccount,
  getPlansCurrent,
  getTarget,
  getFillsSummary,
  getContribution,
  getLog,
  postHalt,
  postSkip,
  deletePendingTarget,
  postTarget,
  authOptions,
  authVerify,
  logout,
  enrollOptions,
  enrollVerify,
  getPushKey,
  postSubscribe,
  getLifePlan,
  putLifePlan,
  deleteLifePlan,
}

/** The response readers, so the in-memory adapter answers through the same checks as the HTTP one. */
export const readers = {
  status: readStatus,
  account: readAccount,
  plan: readPlan,
  target: readTargetState,
  fills: readFills,
  contribution: readContribution,
  log: readLog,
  lifePlan: readLifePlan,
}
