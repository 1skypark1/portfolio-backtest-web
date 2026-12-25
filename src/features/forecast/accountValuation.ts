// Filling the investments from the account's valuation (docs/CONTRACT.md §10.21). Pure: the amount is the gateway's won
// total as it came, rounded only below one won. The one thing computed here is the split of the holdings by their dollar
// values, in whole micro-dollars.

import type { Account } from '../../api/gateway'
import type { AssetChoice } from './ForecastInputs'
import { newAsset, type ForecastForm } from './planModel'

/** The largest amount the plan takes (§10.4). */
const MAX_KRW = 10_000_000_000_000n
/** Weights have two decimals, as the lab shows them. */
const STEPS = 10_000n
/** A KRX code is six or seven characters with digits in it (005930, 0126Z0, Q530036); no US ticker has a digit. */
const KOREAN_SYMBOL = /\d/

export const IMPORTED_PORTFOLIO_NAME = '계좌 보유 비중'

export interface WeightRow {
  symbol: string
  assetId: string
  /** As the gateway gave it. */
  valueUsd: string
  weightPct: number
}

export type AccountWeights =
  /** `dropped` are holdings too small to show in two decimals. */
  | { kind: 'ready'; rows: WeightRow[]; dropped: string[] }
  /** Holdings the dataset has no history for: the amount alone can be taken. */
  | { kind: 'blocked'; symbols: string[] }
  /** Nothing is held. */
  | { kind: 'none' }

export type Valuation =
  /** `rounded` says that something below one won was rounded away. */
  | { kind: 'ready'; amountKrw: number; rounded: boolean; weights: AccountWeights }
  | { kind: 'unknown'; reason: 'never-read' | 'no-value' | 'too-large' }
  /** Korean holdings: the gateway takes every quote as dollars, so its totals are wrong with one of them. */
  | { kind: 'unknown'; reason: 'won-holding'; symbols: string[] }

/** A non-negative money string (§8.3) in millionths; null for anything else. */
function micros(text: string): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(text)
  return m ? BigInt(m[1]!) * 1_000_000n + BigInt((m[2] ?? '').padEnd(6, '0')) : null
}

export function readValuation(account: Account, choices: readonly AssetChoice[]): Valuation {
  const unknown = (reason: 'never-read' | 'no-value' | 'too-large'): Valuation => ({ kind: 'unknown', reason })
  // before the first look the gateway answers zeros
  if (account.asOf === null) return unknown('never-read')

  const held = account.positions.filter((p) => p.qty > 0)
  const korean = held.filter((p) => KOREAN_SYMBOL.test(p.symbol)).map((p) => p.symbol)
  if (korean.length > 0) return { kind: 'unknown', reason: 'won-holding', symbols: korean }
  const krw = micros(account.totalKrw)
  const fx = micros(account.fxUsdKrw)
  const usd = micros(account.totalUsd)
  const cash = micros(account.cashUsd)
  // A holding without a price makes the gateway's total zero, or leaves the holding out of what is shown.
  const priced = held.every((p) => (micros(p.priceUsd) ?? 0n) > 0n && micros(p.valueUsd) !== null)
  if (krw === null || usd === null || cash === null || !fx || !priced) return unknown('no-value')
  if (krw === 0n && (usd > 0n || cash > 0n || held.length > 0)) return unknown('no-value')

  const won = (krw + 500_000n) / 1_000_000n
  if (won > MAX_KRW) return unknown('too-large')
  return { kind: 'ready', amountKrw: Number(won), rounded: krw % 1_000_000n !== 0n, weights: weightsOf(held, choices) }
}

/** The asset of the dataset with this symbol. A ticker can be shared by a sensitivity series; the id is the ETF itself. */
function datasetAsset(symbol: string, choices: readonly AssetChoice[]): string | undefined {
  return (choices.find((c) => c.id === symbol && c.ticker === symbol) ?? choices.find((c) => c.ticker === symbol))?.id
}

function weightsOf(held: Account['positions'], choices: readonly AssetChoice[]): AccountWeights {
  if (held.length === 0) return { kind: 'none' }
  const known = held.map((p) => ({ symbol: p.symbol, valueUsd: p.valueUsd, value: micros(p.valueUsd)!, assetId: datasetAsset(p.symbol, choices) }))
  const missing = known.filter((p) => p.assetId === undefined).map((p) => p.symbol)
  if (missing.length > 0) return { kind: 'blocked', symbols: missing }

  const total = known.reduce((sum, p) => sum + p.value, 0n)
  if (total === 0n) return { kind: 'none' }
  // Largest remainder, so that the shares add up to the whole.
  const shares = known.map((p) => ({ ...p, steps: (p.value * STEPS) / total, rest: (p.value * STEPS) % total }))
  let left = STEPS - shares.reduce((sum, s) => sum + s.steps, 0n)
  for (const share of [...shares].sort((a, b) => (a.rest === b.rest ? 0 : a.rest > b.rest ? -1 : 1))) {
    if (left === 0n) break
    share.steps += 1n
    left -= 1n
  }
  return {
    kind: 'ready',
    rows: shares.filter((s) => s.steps > 0n).map((s) => ({ symbol: s.symbol, assetId: s.assetId!, valueUsd: s.valueUsd, weightPct: Number(s.steps) / 100 })),
    dropped: shares.filter((s) => s.steps === 0n).map((s) => s.symbol),
  }
}

export interface ImportChoice {
  /** The investment to write into; null makes one. */
  targetId: string | null
  amountKrw: number
  /** By dataset id; null leaves the way the item grows as it is. */
  weights: Record<string, number> | null
}

/** The investment an import writes into: the chosen one, else the first. A pension never is. */
export function importTarget(form: ForecastForm, targetId: string | null) {
  const investments = form.assets.filter((a) => a.kind === 'investment')
  return investments.find((a) => a.id === targetId) ?? investments[0] ?? null
}

export function applyImport(form: ForecastForm, { targetId, amountKrw, weights }: ImportChoice): ForecastForm {
  const found = importTarget(form, targetId)
  const item = found ?? newAsset(form.assets, 'investment')
  const next = {
    ...item,
    amountKrw,
    ...(weights
      ? // bounds belong to the weights they were set on; the rule of an earlier copy stays
        { growthKind: 'portfolio' as const, portfolio: { name: IMPORTED_PORTFOLIO_NAME, weights: { ...weights }, rebalance: item.portfolio?.rebalance ?? { kind: 'none' as const } } }
      : {}),
  }
  return { ...form, assets: found ? form.assets.map((a) => (a === found ? next : a)) : [...form.assets, next] }
}
