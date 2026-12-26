// What the phone says on every tab but home (docs/design/phone.md): orders halted, dollars short, account values old.
// Read only. Without a session there is nothing to warn about. Any other failed read (no connection, a server error) keeps
// what was already known: a halt the phone has seen does not vanish because one read failed.

import { GatewayError, type Account, type Gateway, type Plan, type Status } from '../api/gateway'

export type WarningKind = 'halted' | 'short' | 'stale'

export const WARNING_TEXT: Record<WarningKind, string> = { halted: '주문 정지됨', short: '달러 부족', stale: '오래된 데이터' }

/** `plan` and `account` are null when there is none. */
export function warningsFrom(status: Status, plan: Plan | null, account: Account | null): WarningKind[] {
  const out: WarningKind[] = []
  if (status.halted) out.push('halted')
  if (plan?.state === 'PROPOSED' && !plan.funded) out.push('short')
  if (account?.stale) out.push('stale')
  return out
}

const noSession = (error: unknown): boolean => error instanceof GatewayError && error.status === 401

type Read<T> = { ok: true; value: T } | { ok: false; ended: boolean }

const attempt = <T>(read: Promise<T>): Promise<Read<T>> =>
  read.then(
    (value) => ({ ok: true, value }) as const,
    (error: unknown) => ({ ok: false, ended: noSession(error) }) as const,
  )

/** The status is read first, so without a session nothing else is asked. `known` is what the last read said. */
export async function readWarnings(
  gateway: Pick<Gateway, 'getStatus' | 'getPlansCurrent' | 'getAccount'>,
  signal?: AbortSignal,
  known: readonly WarningKind[] = [],
): Promise<readonly WarningKind[]> {
  const status = await attempt(gateway.getStatus(signal))
  if (!status.ok) return status.ended ? [] : known
  const [plan, account] = await Promise.all([attempt(gateway.getPlansCurrent(signal)), attempt(gateway.getAccount(signal))])
  if ((!plan.ok && plan.ended) || (!account.ok && account.ended)) return []
  const now = warningsFrom(status.value, plan.ok ? plan.value : null, account.ok ? account.value : null)
  const kept = known.filter((w) => (w === 'short' && !plan.ok) || (w === 'stale' && !account.ok))
  return (['halted', 'short', 'stale'] as const).filter((w) => now.includes(w) || kept.includes(w))
}
