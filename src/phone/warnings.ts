// What the phone says on every tab but home (docs/design/phone.md): orders halted, dollars short, account values old.
// Read only. Without a session there is nothing to warn about. Any other failed read (no connection, a server error) keeps
// what was already known: a halt the phone has seen does not vanish because one read failed.

import { HALTED_TITLE } from '../features/account/haltMessage'
import { GatewayError, type Account, type Gateway, type Plan, type Status } from '../api/gateway'

export type WarningKind = 'halted' | 'short' | 'stale'

export const WARNING_TEXT: Record<WarningKind, string> = { halted: HALTED_TITLE, short: '달러 부족', stale: '오래된 데이터' }

/** `plan` and `account` are null when there is none. */
export function warningsFrom(status: Status, plan: Plan | null, account: Account | null): WarningKind[] {
  const out: WarningKind[] = []
  if (status.halted) out.push('halted')
  if (plan?.state === 'PROPOSED' && !plan.funded) out.push('short')
  if (account?.stale) out.push('stale')
  return out
}

// What is known, shared by everything that reads the account on a phone: the menu's status and what is read beside it,
// what the home read, a halt made in 내 메뉴 and the end of a session. Outside React: the line is not drawn on home, and
// a read that fails after coming back must not forget a halt it knew.
const KINDS = ['halted', 'short', 'stale'] as const
let known: readonly WarningKind[] = []
/** Counts what was said by something other than `applyRead`, so an older read cannot take it back. */
let said = 0
const saidAt: Partial<Record<WarningKind, number>> = {}
const listeners = new Set<() => void>()

export const knownWarnings = (): readonly WarningKind[] => known

export function subscribeWarnings(onChange: () => void): () => void {
  listeners.add(onChange)
  return () => listeners.delete(onChange)
}

function keep(has: (kind: WarningKind) => boolean): void {
  const next = KINDS.filter(has)
  if (next.join() === known.join()) return
  known = next
  for (const listener of listeners) listener()
}

/** What a screen's own read or action showed. A kind left out stays as it was. */
export function noteWarnings(seen: Partial<Record<WarningKind, boolean>>): void {
  said += 1
  for (const kind of KINDS) if (seen[kind] !== undefined) saidAt[kind] = said
  keep((kind) => seen[kind] ?? known.includes(kind))
}

/** The session is over: nothing that was known belongs to anyone now. */
export const forgetWarnings = (): void => noteWarnings({ halted: false, short: false, stale: false })

/** What the line draws. A plan of a halted day is from before the halt, so its short of dollars is not called for. */
export const shownWarnings = (all: readonly WarningKind[]): readonly WarningKind[] => (all.includes('halted') ? all.filter((kind) => kind !== 'short') : all)

/** Taken before a read; `applyRead` and `noteRead` drop what was said after it. */
export const warningsMark = (): number => said

export function applyRead(mark: number, read: readonly WarningKind[]): void {
  keep((kind) => ((saidAt[kind] ?? 0) > mark ? known : read).includes(kind))
}

/** The same for a read that knows of some kinds only (the account import): the others stay as they are. */
export function noteRead(mark: number, seen: Partial<Record<WarningKind, boolean>>): void {
  noteWarnings(Object.fromEntries(Object.entries(seen).filter(([kind]) => (saidAt[kind as WarningKind] ?? 0) <= mark)))
}

const noSession = (error: unknown): boolean => error instanceof GatewayError && error.status === 401

type Read<T> = { ok: true; value: T } | { ok: false; ended: boolean }

const attempt = <T>(read: Promise<T>): Promise<Read<T>> =>
  read.then(
    (value) => ({ ok: true, value }) as const,
    (error: unknown) => ({ ok: false, ended: noSession(error) }) as const,
  )

/**
 * What the line says beside a status already read (the menu's, useMenuSession.ts), so it is not read twice. `known` is
 * what the last read said.
 */
export async function readWarnings(
  gateway: Pick<Gateway, 'getPlansCurrent' | 'getAccount'>,
  status: Status,
  signal?: AbortSignal,
  known: readonly WarningKind[] = [],
): Promise<readonly WarningKind[]> {
  const [plan, account] = await Promise.all([attempt(gateway.getPlansCurrent(signal)), attempt(gateway.getAccount(signal))])
  if ((!plan.ok && plan.ended) || (!account.ok && account.ended)) return []
  const now = warningsFrom(status, plan.ok ? plan.value : null, account.ok ? account.value : null)
  const kept = known.filter((w) => (w === 'short' && !plan.ok) || (w === 'stale' && !account.ok))
  return KINDS.filter((w) => now.includes(w) || kept.includes(w))
}
