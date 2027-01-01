// What of the account the home, on every width, may write as a number (docs/CONTRACT.md §8.12 'account'). The gateway sends 0.00
// for a value it does not know: a held symbol without a quote or a rate has no price, and one of them zeroes both totals.
// Before the first read `asOf` is null and everything is zero. A real 0 (nothing held, no cash) stays a 0.

import type { Account, Position } from '../../api/gateway'
import { weightRange } from './weightRange'

const zero = (text: string): boolean => /^-?0+(\.0+)?$/.test(text)
const money = (text: string): boolean => /^-?\d+(\.\d+)?$/.test(text)

export interface HomeValues {
  /** The dollar total, the won total, the exchange rate and the cash may be written. */
  usd: boolean
  krw: boolean
  fx: boolean
  cash: boolean
  /** The weights of the target symbols: a target symbol without a price leaves all of them wrong. */
  weights: boolean
  /** Held symbols whose price is not known. */
  unpriced: string[]
  /** Why a total is unknown, or empty. */
  why: string
}

export function homeValues(account: Account): HomeValues {
  if (account.asOf === null) return { usd: false, krw: false, fx: false, cash: false, weights: false, unpriced: [], why: '아직 계좌를 읽지 못했습니다.' }
  const held = account.positions.filter((p) => p.qty > 0)
  const unpriced = held.filter((p) => !money(p.priceUsd) || zero(p.priceUsd)).map((p) => p.symbol)
  const cashMoney = money(account.cashUsd)
  const usd = unpriced.length === 0 && money(account.totalUsd) && !(zero(account.totalUsd) && (held.length > 0 || (cashMoney && !zero(account.cashUsd))))
  const fx = money(account.fxUsdKrw) && !zero(account.fxUsdKrw)
  const empty = usd && zero(account.totalUsd)
  const krw = usd && money(account.totalKrw) && (empty || (fx && !zero(account.totalKrw)))
  const why = unpriced.length > 0 ? `${unpriced.join(', ')}의 시세나 환율을 몰라 평가액을 낼 수 없습니다.` : !usd ? 'Mac이 평가액을 내지 못했습니다.' : !krw ? '환율을 몰라 원화를 낼 수 없습니다.' : ''
  const weights = !account.positions.some((p: Position) => p.band !== 'untracked' && unpriced.includes(p.symbol))
  return { usd, krw, fx, cash: cashMoney, weights, unpriced, why }
}

export const UNKNOWN = '알 수 없음'

/** A weight is wrong when a target symbol has no price; a symbol that is not held is 0 whatever the others are. */
export const weightKnown = (p: Position, values: HomeValues): boolean => values.weights || p.qty === 0

/** The price of a symbol is one the gateway knows. */
export const priceKnown = (p: Position, values: HomeValues): boolean => !values.unpriced.includes(p.symbol) && Number(p.priceUsd) !== 0

/**
 * What the weights say about having nothing to do. `settled` is the only ground for a green "nothing to do": every target
 * weight was read, is known, is not old and is inside its range or is known to have none. `out` counts the known ones
 * outside theirs.
 */
export function weightVerdict(account: Account | null, values: HomeValues | null): { known: boolean; out: number; settled: boolean } {
  const targets = account?.positions.filter((p) => p.band !== 'untracked') ?? []
  const known = values?.weights === true
  const out = known ? targets.filter((p) => p.band !== 'inside').length : 0
  const unsure = account !== null && targets.some((p) => weightRange(account, p).kind === 'unknown')
  return { known, out, settled: known && account?.stale === false && targets.length > 0 && out === 0 && !unsure }
}
