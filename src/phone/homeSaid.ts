// What the home's card says of failed reads while a round of three (status, account, plan) is on its way. The answers come
// in any order, and the title must not name one failure after another on the way: what the last whole round left is kept
// until the status and the plan have answered. Kept words only add doubt. A failure that is in is always said: a status or
// a plan that was not read again must never let the words that place an order through.

import type { GatewayError } from '../api/gateway'

/** Why a shown value is not from the last read, for each of the three. */
export interface Unread {
  status?: GatewayError | null
  account?: GatewayError | null
  plan?: GatewayError | null
}

/** Which of the three is being read again. */
export interface Reading {
  status?: boolean
  account?: boolean
  plan?: boolean
}

/** The failures to speak of, and whether the account or the plan answered, so that the Mac was reached. */
export interface Said {
  unread: Unread
  answered: boolean
}

const failed = ({ status, account, plan }: Unread): boolean => Boolean(status ?? account ?? plan)

/** What is known now; `has` says which of the two has data at all. A read on its way says nothing yet. */
export const saidNow = (unread: Unread, reading: Reading, has: { account: boolean; plan: boolean }): Said => ({
  unread,
  answered: (has.account && !unread.account && !reading.account) || (has.plan && !unread.plan && !reading.plan),
})

/** `settled` is what was known when nothing was being read. */
export function saidWhile(settled: Said, now: Said, reading: Reading): Said {
  if (!failed(settled.unread)) return now
  if (reading.status || reading.plan) {
    const { status, account, plan } = now.unread
    const old = settled.unread
    return { unread: { status: status ?? old.status, account: account ?? old.account, plan: plan ?? old.plan }, answered: settled.answered }
  }
  // Only the account is still out: it changes nothing about what there is to do, but it may be what had answered.
  return { unread: now.unread, answered: now.answered || (Boolean(reading.account) && settled.answered) }
}

export const sameSaid = (a: Said, b: Said): boolean =>
  a.answered === b.answered && a.unread.status === b.unread.status && a.unread.account === b.unread.account && a.unread.plan === b.unread.plan
