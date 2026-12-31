// What the Rebalance and target screens do through the gateway, and the one-line Korean answer to each failure. No React
// in here, so a test drives it with the in-memory gateway. A 401 from the guarded gateway has already ended the session
// (the login screen takes over) or, for the target signature, been turned into SIGNATURE_REJECTED by the session module:
// nothing here decides what a 401 means.

import { GatewayError, type Contribution, type Gateway, type ShownChange, type Target } from '../../api/gateway'
import { errorText } from '../../api/gatewaySession'
import { isCancelled } from './webauthn'

export type Outcome<T> = { ok: true; value: T } | { ok: false; message: string; /** The plan changed under the screen: read it again. */ refresh: boolean }

const failed = (message: string, refresh = false): { ok: false; message: string; refresh: boolean } => ({ ok: false, message, refresh })

/** Whether the gateway may have done what it was asked: no answer came, or none that says it refused. */
const answerLost = (error: unknown): boolean => !(error instanceof GatewayError) || error.status < 400 || error.status >= 500

/** Skips the plan. The screen reads the plan again when it is no longer open, and when the answer was lost: it may be skipped. */
export async function skipPlan(gateway: Gateway, planId: string): Promise<Outcome<void>> {
  try {
    await gateway.postSkip(planId)
    return { ok: true, value: undefined }
  } catch (error) {
    if (error instanceof GatewayError && (error.code === 'plan-not-open' || error.code === 'unknown-plan')) {
      return failed('이 계획은 더 이상 열려 있지 않습니다. 화면을 새로 읽습니다.', true)
    }
    return failed(errorText(error), answerLost(error))
  }
}

/** What waits is not the change the screen showed: another one (`waiting`), or none any more. Nothing was cancelled by this request. */
export const changeMoved = (waiting: boolean): string =>
  waiting ? '대기 중인 변경이 바뀌었습니다. 새 변경은 취소하지 않았습니다. 내용을 확인하세요.' : '대기 중인 변경이 더 이상 없습니다. 이미 취소되었거나 적용되었습니다.'

export type CancelOutcome = { ok: true } | { ok: false; message: string; /** What waits is not what was shown: whether another change does. Null for any other failure. */ moved: { waiting: boolean } | null }

/** Cancels the waiting change the screen showed, and only that one. */
export async function cancelChange(gateway: Pick<Gateway, 'deletePendingTarget'>, shown: ShownChange): Promise<CancelOutcome> {
  try {
    await gateway.deletePendingTarget(shown)
    return { ok: true }
  } catch (error) {
    if (error instanceof GatewayError && (error.code === 'pending-changed' || error.code === 'nothing-pending')) {
      const waiting = error.code === 'pending-changed'
      return { ok: false, message: changeMoved(waiting), moved: { waiting } }
    }
    return { ok: false, message: errorText(error), moved: null }
  }
}

export async function calculateContribution(gateway: Gateway, usd: string): Promise<Outcome<Contribution>> {
  try {
    return { ok: true, value: await gateway.getContribution(usd) }
  } catch (error) {
    const code = error instanceof GatewayError ? error.code : ''
    if (code === 'invalid_target') return failed('목표에 국내 종목이 있어 계산하지 않습니다. 목표에서 빼세요.')
    return failed(code === 'invalid_amount' ? '금액을 확인하세요.' : errorText(error))
  }
}

function targetMessage(error: unknown): string {
  if (isCancelled(error)) return '패스키 확인을 취소했거나 시간이 지났습니다. 변경은 보내지 않았습니다.'
  if (error instanceof GatewayError) {
    switch (error.code) {
      case 'target-unchanged':
        return '현재 목표와 같습니다. 바꾼 것이 없습니다.'
      case 'invalid_target':
        return 'Mac이 이 목표를 받지 않았습니다. 종목 코드, 비중 합계, 상하한을 확인하세요.'
      case 'UV_REQUIRED':
        return '방금 한 패스키 확인이 이 변경에 인정되지 않았습니다. 다시 시도하세요.'
    }
  }
  return errorText(error)
}

/**
 * Proposes the target: a fresh passkey signature for this purpose first, then the change. `sign` is the browser's passkey
 * step (injected, so a test needs no authenticator).
 */
export async function proposeTarget(
  gateway: Gateway,
  target: Target,
  sign: (options: unknown) => Promise<unknown>,
  /** The change itself is being sent; the returned function says that it answered. The passkey step is no wait for one. */
  sending?: () => () => unknown,
): Promise<Outcome<{ effectiveAt: string }>> {
  try {
    await gateway.authVerify(await sign(await gateway.authOptions()), 'target')
    const answered = sending?.()
    try {
      return { ok: true, value: await gateway.postTarget(target) }
    } finally {
      answered?.()
    }
  } catch (error) {
    return failed(targetMessage(error))
  }
}
