// What the phone says on every tab but home (docs/design/phone.md): orders halted, dollars short, account values old.
// Read only. A gateway that does not answer, or no session, says nothing: there is nothing to warn about that is known.

import type { Account, Gateway, Plan, Status } from '../api/gateway'

export type WarningKind = 'halted' | 'short' | 'stale'

export const WARNING_TEXT: Record<WarningKind, string> = { halted: '주문 정지됨', short: '달러 부족', stale: '오래된 데이터' }

/** `plan` and `account` are null when there is none or it could not be read. */
export function warningsFrom(status: Status, plan: Plan | null, account: Account | null): WarningKind[] {
  const out: WarningKind[] = []
  if (status.halted) out.push('halted')
  if (plan?.state === 'PROPOSED' && !plan.funded) out.push('short')
  if (account?.stale) out.push('stale')
  return out
}

/** The status is read first, so without a session nothing else is asked. */
export async function readWarnings(gateway: Pick<Gateway, 'getStatus' | 'getPlansCurrent' | 'getAccount'>, signal?: AbortSignal): Promise<WarningKind[]> {
  let status: Status
  try {
    status = await gateway.getStatus(signal)
  } catch {
    return []
  }
  const [plan, account] = await Promise.all([
    gateway.getPlansCurrent(signal).catch(() => null),
    gateway.getAccount(signal).catch(() => null),
  ])
  return warningsFrom(status, plan, account)
}
