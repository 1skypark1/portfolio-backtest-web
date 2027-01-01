// What comes first on the home, on every width (#240). The screens give what they have read and get one answer with its
// reason; each says it in its own words and shapes, and neither decides anything about it. A new state is added here, and
// the compiler then asks both screens for its words.
//
// The order: a halt that was read, a halt that was taken, a read that failed or has not answered, what the open plan asks
// for, why no plan is made, and then what the account and its weights say. Whether an order may be placed is not asked
// here (placing.ts).

import type { Account, Plan, Status } from '../../api/gateway'
import { blockedText } from './blocked'
import { homeValues, weightVerdict } from './homeValues'
import type { Resource } from './useResource'
import { hasRanges } from './weightRange'

/** What both homes say of old values. The gateway answered, so the Mac is on: what is missing is its read of the account. */
export const STALE_TITLE = '데이터가 오래됨'
export const STALE_DETAIL = '예정된 점검에서 계좌를 읽지 못했습니다. 계속되면 Mac의 인터넷 연결을 확인하세요.'

// The other words that are the same on both homes.
export const IDLE_TITLE = '할 일 없음'
export const QUIET_TITLE = '지금 낼 계획 없음'
export const NO_PLAN_TEXT = '지금 검토할 계획이 없습니다.'
export const ACCOUNT_LOADING_TEXT = '계좌를 읽는 중이라 비중은 아직 알 수 없습니다.'
export const EXECUTING_TITLE = '실행 중'
export const EXECUTING_TEXT = '모든 다리가 묶였습니다.'
export const outsideText = (out: number): string => `${out}종목이 허용 범위 밖입니다.`

/** Which of the failed reads is said, where there are several: the status before the plan before the account. */
export const failedRead = (unread: { status?: unknown; plan?: unknown; account?: unknown }): 'status' | 'plan' | 'account' | null =>
  unread.status ? 'status' : unread.plan ? 'plan' : unread.account ? 'account' : null

export interface HomeFacts {
  status: Pick<Status, 'halted'>
  /** A halt the gateway took that `status` does not have yet; it says nothing once a halt is read. */
  taken: { unread: boolean } | null
  account: Resource<Account>
  plan: Resource<Plan | null>
  /** The code of the last check; null while it is not read. */
  checkCode: string | null
  /** The plan is not to be used: it or the status is being read again, or the status could not be (from 768). */
  unsure?: boolean
  /** Reads that failed, over values that are kept (a phone). */
  unread?: { status?: boolean; account?: boolean; plan?: boolean }
  /** The status read failed as a service that is down does (a phone). */
  statusOutage?: boolean
  /** The account or the plan answered, so the Mac was reached (a phone). */
  answered?: boolean
}

export type HomeNow =
  /** A halt was taken and no status says it yet: nothing says what there is to do until one does. */
  | { kind: 'taken'; unread: boolean }
  | { kind: 'halted' }
  | { kind: 'blocked'; why: string }
  /** A status or a plan that was kept could not be read again. */
  | { kind: 'unread'; what: 'down' | 'status' | 'plan' }
  /** The plan is not read, or not to be used. */
  | { kind: 'checking'; planFailed: boolean }
  | { kind: 'plan' | 'short'; plan: Plan }
  | { kind: 'executing' }
  // From here on nothing is to be placed. `current` is today's plan where there is one: it is over.
  // An account that was never read is called old by the gateway too (docs/CONTRACT.md §8.12), which is not said of it
  // from 768.
  /** No plan today and the account has never been read. */
  | { kind: 'neverRead' }
  /** The account has never been read and there is a plan of today that is over. */
  | { kind: 'neverReadOver' }
  /** No plan today, and the weights are not known. */
  | { kind: 'unweighed'; ranged: boolean }
  /** The values are old; with no plan of today, the weights are known. */
  | { kind: 'stale' }
  /** Nothing to do, and all that says so was read. */
  | { kind: 'idle'; current: Plan | null; ranged: boolean }
  /**
   * Nothing to place, but not all is known to be well. `weights` says what is known of them (`out` of them are outside,
   * `known` has none outside); `kept` says that the account shown could not be read again.
   */
  | { kind: 'quiet'; current: Plan | null; weights: 'loading' | 'failed' | 'unknown' | 'known'; kept: boolean }
  | { kind: 'quiet'; current: Plan | null; weights: 'out'; out: number }

export function homeNow({ status, taken, account, plan, checkCode, unsure = false, unread = {}, statusOutage = false, answered = false }: HomeFacts): HomeNow {
  if (status.halted) return { kind: 'halted' }
  if (taken) return { kind: 'taken', unread: taken.unread }

  const failed = failedRead(unread)
  // The service on the Mac is down only when the status read itself is out, and nothing else answered.
  if (failed === 'status' || failed === 'plan') return { kind: 'unread', what: failed === 'status' && statusOutage && !answered ? 'down' : failed }
  if (plan.status !== 'ready' || unsure) return { kind: 'checking', planFailed: plan.status === 'error' }
  const current = plan.data
  if (current?.state === 'PROPOSED') return { kind: current.funded ? 'plan' : 'short', plan: current }
  if (current?.state === 'EXECUTING') return { kind: 'executing' }

  const data = account.status === 'ready' ? account.data : null
  const why = blockedText(data?.positions ?? null, checkCode)
  if (why !== null) return { kind: 'blocked', why }
  if (!data) return { kind: 'quiet', current, weights: account.status === 'error' ? 'failed' : 'loading', kept: false }
  if (data.asOf === null) return { kind: current ? 'neverReadOver' : 'neverRead' }
  const values = homeValues(data)
  if (!values.weights) {
    // Weights that are not known cannot say that all is well, old or not.
    if (!current) return { kind: 'unweighed', ranged: hasRanges(data) }
    return data.stale ? { kind: 'stale' } : { kind: 'quiet', current, weights: 'unknown', kept: Boolean(unread.account) }
  }
  if (data.stale) return { kind: 'stale' }
  const { out, settled } = weightVerdict(data)
  // Green only when the last check was read too.
  if (settled && !unread.account && checkCode !== null) return { kind: 'idle', current, ranged: hasRanges(data) }
  if (out > 0) return { kind: 'quiet', current, weights: 'out', out }
  return { kind: 'quiet', current, weights: 'known', kept: Boolean(unread.account) }
}
