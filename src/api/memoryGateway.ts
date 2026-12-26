// The in-memory gateway: the second adapter of the `Gateway` seam. It answers from the canonical API examples
// (crates/pbl-gateway/api/examples, passed in as raw JSON) through the same readers the HTTP adapter uses, and keeps the
// little state the screens act on (a session, a halt, a waiting target). Tests drive it; nothing in the app imports it.

import {
  GatewayError,
  readers,
  sameChange,
  type Account,
  type Contribution,
  type FillsSummary,
  type Gateway,
  type LifePlanSnapshot,
  type LogPage,
  type Plan,
  type PushSubscriptionJson,
  type ShownChange,
  type Status,
  type Target,
  type TargetState,
} from './gateway'

/** The example files, parsed. `plan` may be `plans-current.none.json` when a test wants "nothing to do". */
export interface GatewayExamples {
  status: unknown
  account: unknown
  plan: unknown
  target: unknown
  fills: unknown
  contribution: unknown
  log: unknown
  targetPost: unknown
  pushKey: unknown
}

export interface MemoryGateway extends Gateway {
  /** False answers every call but the open ones (`auth/options`, `auth/verify`, `enroll/*`) with 401 SESSION_REQUIRED, as the real gateway does. */
  session: boolean
  /** Every call, in order, as `name` (and the first argument when there is one). */
  readonly calls: string[]
  /** Makes the next call named `name` fail with this error once. */
  failNext(name: keyof Gateway, error: GatewayError): void
  /** Holds back the answer of the next call named `name` until `release()` runs. */
  holdNext(name: keyof Gateway): { release(): void }
  /** Replaces the status the gateway reports (a halt made elsewhere, a ledger that moved). */
  setStatus(patch: Partial<Status>): void
  /** Replaces the target the gateway reports (a change cancelled or proposed on another device). */
  setTarget(patch: Partial<TargetState>): void
}

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

const OPEN = new Set<keyof Gateway>(['authOptions', 'authVerify', 'enrollOptions', 'enrollVerify'])

export function createMemoryGateway(examples: GatewayExamples): MemoryGateway {
  let status: Status = readers.status(clone(examples.status))
  let target: TargetState = readers.target(clone(examples.target))
  const failures = new Map<string, GatewayError[]>()
  const holds = new Map<string, Promise<void>[]>()
  let lifePlan: LifePlanSnapshot = { version: 0, plan: null }
  // a version is never given twice, also after a delete (life_plan.rs)
  let saves = 0
  const calls: string[] = []

  async function enter(name: keyof Gateway, arg?: unknown): Promise<void> {
    calls.push(arg === undefined ? name : `${name} ${String(arg)}`)
    const held = holds.get(name)?.shift()
    if (held) await held
    const failure = failures.get(name)?.shift()
    if (failure) throw failure
    if (!gateway.session && !OPEN.has(name)) throw new GatewayError(401, 'SESSION_REQUIRED')
    // A target signature is a step-up of an open session; only a login signature opens one.
    if (!gateway.session && name === 'authVerify' && arg === 'target') throw new GatewayError(401, 'SESSION_REQUIRED')
  }

  const gateway: MemoryGateway = {
    session: true,
    calls,
    failNext(name, error) {
      failures.set(name, [...(failures.get(name) ?? []), error])
    },
    holdNext(name) {
      let release = (): void => {}
      const promise = new Promise<void>((resolve) => {
        release = resolve
      })
      holds.set(name, [...(holds.get(name) ?? []), promise])
      return { release }
    },
    setStatus(patch) {
      status = { ...status, ...patch }
    },
    setTarget(patch) {
      target = { ...target, ...patch }
    },

    async getStatus(): Promise<Status> {
      await enter('getStatus')
      return clone(status)
    },
    async getAccount(): Promise<Account> {
      await enter('getAccount')
      return readers.account(clone(examples.account))
    },
    async getPlansCurrent(): Promise<Plan | null> {
      await enter('getPlansCurrent')
      return readers.plan(clone(examples.plan))
    },
    async getTarget(): Promise<TargetState> {
      await enter('getTarget')
      return clone(target)
    },
    async getFillsSummary(): Promise<FillsSummary> {
      await enter('getFillsSummary')
      return readers.fills(clone(examples.fills))
    },
    async getContribution(usd: string): Promise<Contribution> {
      await enter('getContribution', usd)
      return { ...readers.contribution(clone(examples.contribution)), usd }
    },
    async getLog(): Promise<LogPage> {
      await enter('getLog')
      return readers.log(clone(examples.log))
    },
    async postHalt(): Promise<void> {
      await enter('postHalt')
      status = { ...status, halted: true, haltCodes: ['OWNER_HALT'], haltedAt: '2000-01-03T15:00:00.000Z', haltedBy: 'owner-phone' }
    },
    async postSkip(planId: string): Promise<void> {
      await enter('postSkip', planId)
    },
    async deletePendingTarget(shown: ShownChange): Promise<void> {
      await enter('deletePendingTarget')
      if (!target.pending) throw new GatewayError(409, 'nothing-pending')
      if (!sameChange(target.pending, shown)) throw new GatewayError(409, 'pending-changed')
      status = { ...status, targetPending: null }
      target = { ...target, pending: null }
    },
    async postTarget(_target: Target): Promise<{ effectiveAt: string }> {
      await enter('postTarget')
      const out = clone(examples.targetPost) as { effectiveAt: string }
      return { effectiveAt: out.effectiveAt }
    },
    async authOptions(): Promise<unknown> {
      await enter('authOptions')
      return { publicKey: { challenge: 'AAAA', allowCredentials: [] } }
    },
    async authVerify(_credential: unknown, purpose: 'login' | 'target' = 'login'): Promise<void> {
      await enter('authVerify', purpose)
      if (purpose === 'login') gateway.session = true
    },
    async logout(): Promise<void> {
      await enter('logout')
      gateway.session = false
    },
    async enrollOptions(code: string): Promise<unknown> {
      await enter('enrollOptions', code)
      return { publicKey: { challenge: 'AAAA' } }
    },
    async enrollVerify(code: string): Promise<void> {
      await enter('enrollVerify', code)
    },
    async getPushKey(): Promise<string> {
      await enter('getPushKey')
      return (clone(examples.pushKey) as { publicKey: string }).publicKey
    },
    async postSubscribe(_subscription: PushSubscriptionJson): Promise<void> {
      await enter('postSubscribe')
    },
    async getLifePlan(): Promise<LifePlanSnapshot> {
      await enter('getLifePlan')
      return clone(lifePlan)
    },
    async putLifePlan(base: number, plan: object): Promise<{ version: number }> {
      await enter('putLifePlan', base)
      if (base !== lifePlan.version) throw new GatewayError(409, 'version-conflict')
      lifePlan = { version: (saves += 1), plan: clone(plan) }
      return { version: lifePlan.version }
    },
    async deleteLifePlan(base: number): Promise<void> {
      await enter('deleteLifePlan', base)
      if (base !== lifePlan.version) throw new GatewayError(409, 'version-conflict')
      lifePlan = { version: 0, plan: null }
    },
  }
  return gateway
}
